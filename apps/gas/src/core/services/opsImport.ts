/**
 * นำเข้าแผนปฏิบัติงานโครงการและรายละเอียดการจัดสรรงบประมาณของจังหวัด (ADR-013)
 * หน้าเว็บอ่านไฟล์ + จับคู่ + ให้ผู้ใช้ตรวจ แล้วส่ง "แถวที่ยืนยันแล้ว" มาที่นี่
 * - MATCH: เติมวันดำเนินการ + งบส่วนจังหวัด (ไม่แก้ยอดตามแผนของกรม) + ผู้รับผิดชอบโครงการ
 * - NEW: เพิ่มเป็นกิจกรรม "เพิ่มเอง" ใต้โครงการเดิม/โครงการใหม่ — แหล่งเงินอื่น (เช่น GCF) แยกเป็นแผนของแหล่งเงินอื่น
 * ทำซ้ำได้ (idempotent): รายการเพิ่มเองชื่อเดิมใต้หัวข้อเดิมจะถูกใช้ซ้ำ ไม่สร้างใหม่
 */
import {
  AppError, cleanText, opsNorm, type Activity, type FundingSource, type OpsApplyResult, type OpsApplyRow, type PlanDoc, type PlanItem, type Project,
} from '@kpp/domain';
import { requireRole } from '../auth';
import { audit, bumpDataVersion, findById, live, newMeta, nowIso, type Ctx } from '../context';
import { decodeUpload, MIME_OF, safeFileName, sniff } from './files';
import { addPlanItem, assignPlanItems } from './plans';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const OTHER_CODE = 'OTHER';

function otherFundingSource(ctx: Ctx): FundingSource {
  const fs = live(ctx.env.db.list<FundingSource>('FundingSources')).find((f) => f.code === OTHER_CODE);
  if (fs) return fs;
  const row: FundingSource = { ...newMeta(ctx), code: OTHER_CODE, name: 'แหล่งเงินอื่น (นอกงบกรมส่งเสริมการเกษตร)', shortName: 'แหล่งเงินอื่น' };
  ctx.env.db.insert('FundingSources', [row as unknown as Record<string, unknown>]);
  audit(ctx, 'fundingSource.create', 'FundingSource', row.id, { after: { code: OTHER_CODE, name: row.name } });
  return row;
}

/** แผนของแหล่งเงินอื่นในปีงบ (สร้างครั้งแรกที่ใช้) */
function otherPlanDoc(ctx: Ctx, fiscalYear: number, fileName: string): PlanDoc {
  const fs = otherFundingSource(ctx);
  const doc = live(ctx.env.db.list<PlanDoc>('PlanDocs')).find((d) => d.status === 'ACTIVE' && Number(d.fiscalYear) === fiscalYear && d.fundingSourceId === fs.id);
  if (doc) return doc;
  const row: PlanDoc = {
    ...newMeta(ctx), fiscalYear, fundingSourceId: fs.id, round: 1, title: `แผนงานแหล่งเงินอื่น ปีงบประมาณ ${fiscalYear}`, docNo: '', docDate: '',
    budgetType: 'แหล่งเงินอื่น', totalSatang: 0, leafCount: 0, sourceFileId: '', sourceFileName: fileName, status: 'ACTIVE',
    note: 'สร้างจากแผนปฏิบัติงานจังหวัด (โครงการที่ไม่ใช้งบกรมส่งเสริมการเกษตร)', sourceSha256: '', editCount: 0,
  };
  ctx.env.db.insert('PlanDocs', [row as unknown as Record<string, unknown>]);
  audit(ctx, 'plan.createOther', 'PlanDoc', row.id, { after: { title: row.title } });
  return row;
}

/** หัวข้อโครงการใหม่ (ระดับบนสุดของแผน) — ใช้ซ้ำถ้ามีชื่อเดียวกันแล้ว */
function planProject(ctx: Ctx, doc: PlanDoc, name: string, note: string): PlanItem {
  const all = ctx.env.db.list<PlanItem>('PlanItems').filter((i) => i.planDocId === doc.id);
  const live_ = all.filter((i) => !i.isDeleted);
  const same = live_.find((i) => i.kind === 'PROJECT' && opsNorm(i.name) === opsNorm(name));
  if (same) return same;
  const seq = Math.max(0, ...all.map((i) => Number(i.seq))) + 1;
  const planIndex = Math.max(0, ...all.map((i) => Number(i.planIndex) || 0)) + 1;
  const row: PlanItem = {
    ...newMeta(ctx), planDocId: doc.id, fiscalYear: doc.fiscalYear, seq, parentSeq: 0, depth: 1, kind: 'PROJECT', number: '*',
    name: cleanText(name, 300), unit: '', quantity: 0, amountSatang: 0, isLeaf: false, planIndex, projectSeq: seq, activitySeq: 0, code: '',
    workgroupId: '', projectId: '', activityId: '', assignedAt: '', assignedBy: '', manual: true, note: cleanText(note, 500),
  };
  ctx.env.db.insert('PlanItems', [row as unknown as Record<string, unknown>]);
  audit(ctx, 'plan.addProject', 'PlanItem', row.id, { after: { name: row.name, doc: doc.title } });
  return row;
}

function setOps(ctx: Ctx, activityId: string, r: OpsApplyRow, round: number): void {
  const a = findById<Activity>(ctx, 'Activities', activityId, 'กิจกรรม');
  const start = ISO.test(r.opStart) ? r.opStart : '';
  const end = ISO.test(r.opEnd) ? r.opEnd : start;
  const next = {
    startDate: start, endDate: end, opText: cleanText(r.opText, 300),
    provAllocSatang: Math.max(0, Math.round(Number(r.amountSatang) || 0)), provAllocRound: round,
  };
  const before = { startDate: a.startDate || '', endDate: a.endDate || '', opText: a.opText || '', provAllocSatang: Number(a.provAllocSatang) || 0, provAllocRound: Number(a.provAllocRound) || 0 };
  if (JSON.stringify(before) === JSON.stringify(next)) return;
  ctx.env.db.update('Activities', a.id, { ...a, ...next, version: a.version + 1, updatedAt: nowIso(ctx), updatedBy: ctx.user?.sub ?? 'system' });
  audit(ctx, 'activity.ops', 'Activity', a.id, { projectId: a.projectId, before, after: next });
}

function setOwner(ctx: Ctx, projectId: string, owner: string): boolean {
  const name = cleanText(owner, 200);
  if (!name) return false;
  const p = findById<Project>(ctx, 'Projects', projectId, 'โครงการ');
  if ((p.ownerName || '') === name) return false;
  ctx.env.db.update('Projects', p.id, { ...p, ownerName: name, version: p.version + 1, updatedAt: nowIso(ctx), updatedBy: ctx.user?.sub ?? 'system' });
  audit(ctx, 'project.owner', 'Project', p.id, { projectId: p.id, before: { ownerName: p.ownerName || '' }, after: { ownerName: name } });
  return true;
}

export function applyOpsPlan(ctx: Ctx, b: { fiscalYear: number; planDocId: string; round: number; fileName: string; base64?: string; rows: OpsApplyRow[] }): OpsApplyResult {
  const u = requireRole(ctx, 'minisuper', 'superadmin');
  const fy = Number(b.fiscalYear);
  if (!Number.isInteger(fy) || fy < 2560 || fy > 2650) throw new AppError('VALIDATION_FAILED', 'ปีงบประมาณไม่ถูกต้อง');
  const doc = findById<PlanDoc>(ctx, 'PlanDocs', String(b.planDocId), 'แผนงบประมาณ');
  if (doc.status !== 'ACTIVE' || Number(doc.fiscalYear) !== fy) throw new AppError('VALIDATION_FAILED', 'แผนที่เลือกไม่ใช่แผนปัจจุบันของปีนี้');
  const round = Math.max(1, Math.min(20, Number(b.round) || 1));
  const rows = Array.isArray(b.rows) ? b.rows.slice(0, 500) : [];
  if (!rows.length) throw new AppError('VALIDATION_FAILED', 'ไม่มีรายการที่จะนำเข้า');
  const fileName = safeFileName(b.fileName || 'แผนปฏิบัติงานจังหวัด.xlsx', 'xlsx');

  // เก็บไฟล์ต้นฉบับไว้ใน Drive (ตรวจย้อนได้)
  let sourceFileId = '';
  if (b.base64) {
    const bytes = decodeUpload(ctx, String(b.base64));
    const type = sniff(bytes);
    if (type !== 'xlsx' && type !== 'xls') throw new AppError('VALIDATION_FAILED', 'ไฟล์ต้นฉบับต้องเป็น Excel');
    sourceFileId = ctx.env.files.save('00_System/plans', fileName, MIME_OF[type], bytes).id;
  }

  const res: OpsApplyResult = { matched: 0, added: 0, projectsCreated: 0, ownersSet: 0, skipped: [], otherDocId: '', sourceFileId };
  const newProjects = new Map<string, PlanItem>();
  const ownerDone = new Map<string, string>();
  const groups = new Set(live(ctx.env.db.list<{ id: string; isDeleted?: boolean }>('Workgroups')).map((g) => g.id));
  const note = `แผนปฏิบัติงานจังหวัด ครั้งที่ ${round} (${fileName})`;
  const touch = (projectId: string, owner: string) => {
    if (!owner || !projectId) return;
    // หลาย block ใช้โครงการเดียวกัน → รวมชื่อไม่ซ้ำ
    const prev = ownerDone.get(projectId);
    const merged = prev ? [...new Set([...prev.split(', '), ...owner.split(', ')])].join(', ') : owner;
    ownerDone.set(projectId, merged);
  };

  for (const r of rows) {
    const where = { sheet: cleanText(r.sheet, 80), row: Number(r.row) || 0 };
    try {
      if (r.action === 'SKIP') continue;
      const wgId = groups.has(String(r.workgroupId)) ? String(r.workgroupId) : '';
      let item: PlanItem;
      if (r.action === 'MATCH') {
        item = findById<PlanItem>(ctx, 'PlanItems', String(r.itemId), 'รายการในแผน');
        if (!item.isLeaf || item.isDeleted) throw new AppError('VALIDATION_FAILED', 'รายการในแผนไม่ใช่กิจกรรมย่อยสุดท้าย');
        res.matched++;
      } else if (r.action === 'NEW') {
        let parent: PlanItem;
        if (r.newProject) {
          const key = cleanText(r.newProject.key, 200) || cleanText(r.newProject.name, 200);
          let p = newProjects.get(key);
          if (!p) {
            const target = r.newProject.otherFund ? otherPlanDoc(ctx, fy, fileName) : doc;
            if (r.newProject.otherFund) res.otherDocId = target.id;
            const before = ctx.env.db.list<PlanItem>('PlanItems').length;
            p = planProject(ctx, target, r.newProject.name, note);
            if (ctx.env.db.list<PlanItem>('PlanItems').length > before) res.projectsCreated++;
            newProjects.set(key, p);
          }
          parent = p;
        } else {
          parent = findById<PlanItem>(ctx, 'PlanItems', String(r.parentId), 'หัวข้อในแผน');
        }
        const name = cleanText(r.name, 300);
        const existing = live(ctx.env.db.list<PlanItem>('PlanItems')).find((i) => i.planDocId === parent.planDocId && Number(i.parentSeq) === Number(parent.seq) && i.manual && opsNorm(i.name) === opsNorm(name));
        if (existing) item = existing;
        else {
          item = addPlanItem(ctx, { parentId: parent.id, name, amountSatang: Math.round(Number(r.amountSatang) || 0), note, workgroupId: wgId || undefined });
          res.added++;
        }
      } else continue;

      if (!item.workgroupId && wgId) {
        const a = assignPlanItems(ctx, { itemIds: [item.id], workgroupId: wgId });
        if (a.skipped.length) throw new AppError('VALIDATION_FAILED', a.skipped[0].reason);
        item = findById<PlanItem>(ctx, 'PlanItems', item.id, 'รายการ');
      }
      if (!item.activityId) { res.skipped.push({ ...where, reason: 'ยังไม่มีกลุ่มงานรับผิดชอบ — เลือกกลุ่มงานก่อน' }); continue; }
      setOps(ctx, item.activityId, r, round);
      touch(item.projectId, cleanText(r.owner, 200));
    } catch (e) {
      res.skipped.push({ ...where, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  for (const [pid, owner] of ownerDone) if (setOwner(ctx, pid, owner)) res.ownersSet++;

  // ยอดรวมของแผนแหล่งเงินอื่น = ผลรวมรายการ
  if (res.otherDocId) {
    const od = findById<PlanDoc>(ctx, 'PlanDocs', res.otherDocId, 'แผน');
    const leaves = live(ctx.env.db.list<PlanItem>('PlanItems')).filter((i) => i.planDocId === od.id && i.isLeaf);
    ctx.env.db.update('PlanDocs', od.id, { ...od, totalSatang: leaves.reduce((s, i) => s + Number(i.amountSatang), 0), leafCount: leaves.length, version: od.version + 1, updatedAt: nowIso(ctx), updatedBy: u.sub });
  }
  audit(ctx, 'plan.opsImport', 'PlanDoc', doc.id, {
    after: { file: fileName, round, rows: rows.length, matched: res.matched, added: res.added, projects: res.projectsCreated, owners: res.ownersSet, skipped: res.skipped.length, sourceFileId },
  });
  bumpDataVersion(ctx);
  return res;
}
