/**
 * นำเข้าแผนปฏิบัติงานจังหวัด (Excel แยก sheet ตามกลุ่มงาน) — ADR-013
 * อ่านไฟล์ในเบราว์เซอร์ → จับคู่กับกิจกรรมในแผน → ผู้ดูแลตรวจทุกแถว → ยืนยันจึงบันทึก
 */
import { useEffect, useMemo, useState } from 'react';
import {
  detectPlanFileKind, formatBaht, formatThaiDate, matchOpsRows, opsBlockProject, opsIsOtherFund, opsSheetGroup, parseOpsWorkbook, readXlsx,
  type OpsApplyResult, type OpsApplyRow, type OpsMatch, type OpsRow, type PlanDetail, type PlanItem,
} from '@kpp/domain';
import { call, fileToBase64 } from '../../api/client';
import { ErrorBox, useLookups, useSubmit, useToast } from '../../components/ui';

type Choice = { include: boolean; target: string; parent: string; group: string };
/** target: "item:<id>" | "new" | "skip" · parent: "item:<id>" | "newproj" | "other" */

interface Loaded {
  file: File;
  sheets: Array<{ name: string; count: number; group: string; use: boolean }>;
  fiscalYear: number;
  round: number;
  rows: OpsRow[];
  matches: OpsMatch[];
}

const wholeMonth = (a: string, b: string) => a.endsWith('-01') && a.slice(0, 7) === b.slice(0, 7) && new Date(`${b}T00:00:00Z`).getUTCDate() === new Date(Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)), 0)).getUTCDate();
const fmtRange = (a: string, b: string) => (!a ? '' : a === b || !b ? formatThaiDate(a) : wholeMonth(a, b) ? `ทั้งเดือน ${formatThaiDate(a).replace(/^1\s/, '')}` : `${formatThaiDate(a)} – ${formatThaiDate(b)}`);

export default function OpsImport({ fy, plan, onCancel, onDone, initialFile, onPlanFile }: {
  fy: number; plan: PlanDetail; onCancel: () => void; onDone: () => void;
  /** ไฟล์ที่ส่งต่อมาจากหน้านำเข้าแผนงบประมาณ (อ่านให้ทันที) */
  initialFile?: File;
  /** ไฟล์เป็นแบบ คง.2 → ส่งต่อไปหน้านำเข้าแผนงบประมาณ */
  onPlanFile?: (f: File) => void;
}) {
  const l = useLookups();
  const toast = useToast();
  const { busy, error, run } = useSubmit();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [result, setResult] = useState<OpsApplyResult | null>(null);
  const groups = useMemo(() => l.workgroups.filter((g) => !g.noActivities), [l.workgroups]);
  const items = plan.items;
  const leaves = useMemo(() => new Map(items.filter((i) => i.isLeaf).map((i) => [i.id, i])), [items]);
  const projects = useMemo(() => items.filter((i) => i.kind === 'PROJECT'), [items]);

  const analyse = (file: File, sheetsIn: Array<{ name: string; rows: unknown[][] }>, use: Set<string>) => {
    const picked = sheetsIn.filter((s) => use.has(s.name));
    const { fiscalYear, rows } = parseOpsWorkbook(picked, fy);
    const groupOf = (s: string) => opsSheetGroup(s, groups);
    const matches = matchOpsRows(rows, items, groupOf);
    const per = sheetsIn.map((s) => ({ name: s.name, count: parseOpsWorkbook([s], fy).rows.length, group: groupOf(s.name), use: use.has(s.name) }));
    const title = String(sheetsIn[0]?.rows.slice(0, 4).flat().join(' ') ?? '');
    const round = Number(/ครั้งที่\s*(\d+)/.exec(title)?.[1] ?? 1) || 1;
    setLoaded({ file, sheets: per, fiscalYear, round, rows, matches });
    setChoices(rows.map((r, i) => {
      const m = matches[i];
      const proj = m.itemId ? '' : opsBlockProject(rows, matches, i, items);
      return {
        include: true,
        target: m.itemId ? `item:${m.itemId}` : 'new',
        parent: opsIsOtherFund(r.blockName) ? 'other' : proj ? `item:${proj}` : 'newproj',
        group: groupOf(r.sheet),
      };
    }));
    setResult(null);
  };

  const [raw, setRaw] = useState<Array<{ name: string; rows: unknown[][] }>>([]);
  const [wrong, setWrong] = useState<{ file: File; kind: 'PLAN' | 'UNKNOWN' } | null>(null);
  const onFile = (file: File | undefined) => void run(async () => {
    if (!file) return;
    setWrong(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error('ต้องเป็นไฟล์ Excel (.xlsx) — ถ้าเป็น .xls ให้เปิดใน Excel แล้วบันทึกเป็น .xlsx ก่อน');
    const sheets = readXlsx(bytes);
    if (!sheets.length) throw new Error('อ่านไฟล์ไม่ได้ — ต้องเป็นไฟล์ Excel (.xlsx)');
    const kind = detectPlanFileKind(sheets, fy);
    if (kind !== 'OPS') { setLoaded(null); setWrong({ file, kind }); return; }
    setRaw(sheets);
    // ค่าเริ่มต้น: เฉพาะ sheet ที่ชื่อตรงกับกลุ่มงาน (sheet สรุป/ซ่อน/ปีเก่าไม่เลือก)
    const use = new Set(sheets.filter((s) => opsSheetGroup(s.name, groups)).map((s) => s.name));
    analyse(file, sheets, use);
  });
  const [auto] = useState(initialFile);
  useEffect(() => { if (auto) onFile(auto); }, [auto]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleSheet = (name: string) => {
    if (!loaded) return;
    const use = new Set(loaded.sheets.filter((s) => s.use).map((s) => s.name));
    if (use.has(name)) use.delete(name); else use.add(name);
    analyse(loaded.file, raw, use);
  };
  const setC = (i: number, patch: Partial<Choice>) => setChoices((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const summary = useMemo(() => {
    const s = { match: 0, part: 0, add: 0, newProj: 0, other: 0, skip: 0, noDate: 0, fixed: 0, total: 0 };
    if (!loaded) return s;
    loaded.rows.forEach((r, i) => {
      const c = choices[i];
      if (!c?.include || c.target === 'skip') { s.skip++; return; }
      s.total += r.amountSatang;
      if (c.target.startsWith('item:')) {
        s.match++;
        const it = leaves.get(c.target.slice(5));
        if (it && Number(it.amountSatang) !== r.amountSatang) s.part++;
      } else { s.add++; if (c.parent === 'other') s.other++; if (c.parent === 'newproj') s.newProj++; }
      if (!r.date.start) s.noDate++;
      if (r.date.flags.some((f) => f.startsWith('แก้ปี') || f.startsWith('Excel'))) s.fixed++;
    });
    return s;
  }, [loaded, choices, leaves]);

  const apply = () => void run(async () => {
    if (!loaded) return;
    const rows: OpsApplyRow[] = loaded.rows.map((r, i) => {
      const c = choices[i];
      const base = {
        sheet: r.sheet, row: r.row, name: r.name, amountSatang: r.amountSatang, opStart: r.date.start, opEnd: r.date.end, opText: r.date.text,
        owner: r.owner, workgroupId: c.group,
      };
      if (!c.include || c.target === 'skip') return { ...base, action: 'SKIP' as const };
      if (c.target.startsWith('item:')) return { ...base, action: 'MATCH' as const, itemId: c.target.slice(5) };
      if (c.parent.startsWith('item:')) return { ...base, action: 'NEW' as const, parentId: c.parent.slice(5) };
      return { ...base, action: 'NEW' as const, newProject: { key: `${c.parent}:${r.sheet}:${r.blockNo}`, name: r.blockName, otherFund: c.parent === 'other' } };
    });
    const res = await call('plans.applyOps', {
      fiscalYear: loaded.fiscalYear, planDocId: plan.doc.id, round: loaded.round, fileName: loaded.file.name, base64: await fileToBase64(loaded.file), rows,
    });
    setResult(res);
    toast(`นำเข้าแล้ว: จับคู่ ${res.matched} · เพิ่มใหม่ ${res.added}`);
  });

  if (result) {
    return (
      <section className="card ops-import">
        <h2 className="h-md">นำเข้าแผนปฏิบัติงานจังหวัดแล้ว</h2>
        <ul className="ops-res">
          <li>เติมวันดำเนินการและงบส่วนจังหวัดให้กิจกรรมเดิม <b>{result.matched}</b> รายการ</li>
          <li>เพิ่มกิจกรรมใหม่ (ป้าย "เพิ่มเอง") <b>{result.added}</b> รายการ{result.projectsCreated ? <> ในโครงการใหม่ <b>{result.projectsCreated}</b> โครงการ</> : null}</li>
          <li>บันทึกผู้รับผิดชอบโครงการ <b>{result.ownersSet}</b> โครงการ</li>
          {result.otherDocId && <li>โครงการแหล่งเงินอื่นอยู่ในแผน "แผนงานแหล่งเงินอื่น" (เลือกได้ที่ช่อง "แผน" ด้านบน)</li>}
          <li>ไฟล์ต้นฉบับเก็บไว้ใน Google Drive แล้ว</li>
        </ul>
        {result.skipped.length > 0 && (
          <div className="notice notice-warn">
            <b>ไม่ได้นำเข้า {result.skipped.length} รายการ</b>
            <ul>{result.skipped.map((s) => <li key={`${s.sheet}-${s.row}`}>{s.sheet} แถว {s.row}: {s.reason}</li>)}</ul>
          </div>
        )}
        <div className="btn-row"><button className="btn" onClick={onDone}>กลับไปหน้าแผนงาน</button></div>
      </section>
    );
  }

  return (
    <section className="card ops-import">
      <div className="ops-head">
        <div>
          <h2 className="h-md" style={{ margin: 0 }}>นำเข้าแผนปฏิบัติงานจังหวัด</h2>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            ไฟล์ Excel "แผนปฏิบัติงานโครงการ และรายละเอียดการจัดสรรงบประมาณ" (แยก sheet ตามกลุ่มงาน) · ระบบอ่านรายการระดับจังหวัด งบ และวันที่ดำเนินการ
            แล้วจับคู่กับกิจกรรมในแผน "{plan.doc.title}" — <b>ยอดตามแผนของกรมไม่ถูกแก้</b> ยอดในไฟล์บันทึกเป็น "งบส่วนจังหวัด"
          </p>
        </div>
        <button className="btn btn-ghost" onClick={onCancel}>ปิด</button>
      </div>
      {error && <ErrorBox error={error} />}
      {wrong && (
        <div className="notice notice-warn kind-switch" role="alert">
          <div>
            <b>{wrong.kind === 'PLAN' ? `ไฟล์ "${wrong.file.name}" เป็นแผนงบประมาณแบบ คง.2 ของกรม` : `ไม่พบรายการแผนปฏิบัติงานจังหวัดในไฟล์ "${wrong.file.name}"`}</b>
            <p style={{ margin: '4px 0 0' }}>
              {wrong.kind === 'PLAN'
                ? 'ไฟล์ คง.2 นำเข้าด้วย "นำเข้าแผนงบประมาณ" (สร้าง/แทนที่แผนของกรม) — หน้านี้ใช้กับไฟล์แผนปฏิบัติงานจังหวัดที่แยก sheet ตามกลุ่มงาน'
                : 'ไฟล์ต้องมีหัวตาราง ลำดับ · โครงการ/กิจกรรม · หน่วยเบิกจ่าย/ผู้รับผิดชอบ · งบประมาณ · วันที่ดำเนินการ และแยก sheet ตามกลุ่มงาน'}
            </p>
          </div>
          {wrong.kind === 'PLAN' && onPlanFile && <button className="btn" onClick={() => onPlanFile(wrong.file)}>นำเข้าเป็นแผนงบประมาณ (คง.2)</button>}
        </div>
      )}
      <label className="field ops-file">
        <span>เลือกไฟล์ Excel</span>
        <input type="file" accept=".xlsx" onChange={(e) => onFile(e.target.files?.[0])} disabled={busy} />
      </label>

      {loaded && (
        <>
          <div className="ops-sheets" role="group" aria-label="sheet ที่นำเข้า">
            {loaded.sheets.map((s) => (
              <label key={s.name} className={`chip-check ${s.use ? 'is-on' : ''}`}>
                <input type="checkbox" checked={s.use} onChange={() => toggleSheet(s.name)} />
                {s.name.trim()} <small>({s.count} รายการ{s.group ? '' : ' · ไม่ตรงกลุ่มงาน'})</small>
              </label>
            ))}
            <label className="field ops-round"><span>ครั้งที่จัดสรร</span>
              <input type="number" min={1} max={20} value={loaded.round} onChange={(e) => setLoaded({ ...loaded, round: Math.max(1, Number(e.target.value) || 1) })} />
            </label>
          </div>

          <div className="ops-sum" aria-live="polite">
            <span><b>{loaded.rows.length}</b> รายการ · รวม <b>{formatBaht(summary.total)}</b> บาท</span>
            <span className="tag tag-ok">จับคู่ {summary.match}{summary.part ? ` (เป็นส่วนจังหวัด ${summary.part})` : ''}</span>
            <span className="tag tag-new">เพิ่มใหม่ {summary.add}{summary.other ? ` · แหล่งเงินอื่น ${summary.other}` : ''}{summary.newProj ? ` · อยู่ในโครงการใหม่ ${summary.newProj}` : ''}</span>
            {summary.fixed > 0 && <span className="tag tag-warn">แก้ปีอัตโนมัติ {summary.fixed}</span>}
            {summary.noDate > 0 && <span className="tag tag-warn">ไม่มีวันที่ {summary.noDate}</span>}
            {summary.skip > 0 && <span className="tag">ข้าม {summary.skip}</span>}
          </div>

          <div className="table-wrap">
            <table className="table ops-table">
              <thead>
                <tr><th>นำเข้า</th><th>รายการในไฟล์</th><th className="r">งบ (บาท)</th><th>วันที่ดำเนินการ</th><th>จับคู่กับกิจกรรมในแผน</th></tr>
              </thead>
              <tbody>
                {loaded.rows.map((r, i) => (
                  <OpsRowView key={`${r.sheet}-${r.row}`} r={r} m={loaded.matches[i]} c={choices[i]} leaves={leaves} projects={projects} groups={groups}
                    onChange={(p) => setC(i, p)} />
                ))}
              </tbody>
            </table>
          </div>

          <div className="ops-foot">
            <p className="small muted" style={{ margin: 0 }}>
              กด "ยืนยันนำเข้า" แล้วระบบจะ: เติมวันดำเนินการ (เก็บข้อความเดิมไว้) · บันทึกงบส่วนจังหวัดครั้งที่ {loaded.round} · บันทึกผู้รับผิดชอบโครงการ (เห็นเฉพาะเจ้าหน้าที่) ·
              เพิ่มกิจกรรมใหม่เป็น "เพิ่มเอง" — ไม่แตะวันเบิกครบ และนำเข้าซ้ำได้โดยไม่สร้างรายการซ้ำ
            </p>
            <button className="btn btn-lg" onClick={apply} disabled={busy || !summary.match && !summary.add}>{busy ? 'กำลังนำเข้า…' : 'ยืนยันนำเข้า'}</button>
          </div>
        </>
      )}
    </section>
  );
}

function OpsRowView({ r, m, c, leaves, projects, groups, onChange }: {
  r: OpsRow; m: OpsMatch; c: Choice; leaves: Map<string, PlanItem>; projects: PlanItem[]; groups: Array<{ id: string; name: string }>; onChange: (p: Partial<Choice>) => void;
}) {
  if (!c) return null;
  const it = c.target.startsWith('item:') ? leaves.get(c.target.slice(5)) : undefined;
  const part = it && Number(it.amountSatang) !== r.amountSatang;
  const cand = m.candidates.filter((x) => leaves.has(x.itemId));
  const groupDiff = it && it.workgroupId && c.group && it.workgroupId !== c.group;
  return (
    <tr className={!c.include || c.target === 'skip' ? 'is-off' : ''}>
      <td data-label="นำเข้า"><input type="checkbox" checked={c.include} onChange={(e) => onChange({ include: e.target.checked })} aria-label={`นำเข้า ${r.name}`} /></td>
      <td data-label="รายการในไฟล์" className="primary">
        <span className="xs muted">{r.sheet.trim()} · แถว {r.row} · โครงการที่ {r.blockNo}</span>
        <div>{r.name}</div>
        {r.owner && <span className="xs muted">ผู้รับผิดชอบ: {r.owner}</span>}
      </td>
      <td data-label="งบ (บาท)" className="r num">{formatBaht(r.amountSatang)}
        {it && <div className="xs muted">{part ? `ส่วนจังหวัด จากแผน ${formatBaht(Number(it.amountSatang))}` : 'เท่าแผน'}</div>}
      </td>
      <td data-label="วันที่ดำเนินการ">
        {r.date.start ? <b>{fmtRange(r.date.start, r.date.end)}</b> : <span className="muted">—</span>}
        {r.date.text && <div className="xs muted">“{r.date.text}”</div>}
        {r.date.flags.map((f) => <span key={f} className={`tag ${/แก้ปี|Excel|อ่านไม่ได้/.test(f) ? 'tag-warn' : ''}`}>{f}</span>)}
      </td>
      <td data-label="จับคู่กับกิจกรรมในแผน" className="ops-pick">
        <select value={c.target} onChange={(e) => onChange({ target: e.target.value })} aria-label="จับคู่กับกิจกรรมในแผน">
          {cand.map((x) => {
            const li = leaves.get(x.itemId)!;
            return <option key={x.itemId} value={`item:${x.itemId}`}>{Math.round(x.score * 100)}% · {li.number} {li.name.slice(0, 70)} ({formatBaht(Number(li.amountSatang))})</option>;
          })}
          {c.target.startsWith('item:') && !cand.some((x) => `item:${x.itemId}` === c.target) && it && <option value={c.target}>{it.number} {it.name.slice(0, 70)}</option>}
          <option value="new">＋ เพิ่มเป็นกิจกรรมใหม่ (เพิ่มเอง)</option>
          <option value="skip">ข้ามรายการนี้</option>
        </select>
        {c.target === 'new' && (
          <select value={c.parent} onChange={(e) => onChange({ parent: e.target.value })} aria-label="อยู่ภายใต้">
            {projects.map((p) => <option key={p.id} value={`item:${p.id}`}>ใต้: {p.number} {p.name.slice(0, 70)}</option>)}
            <option value="newproj">โครงการใหม่: {r.blockName.slice(0, 60)}</option>
            <option value="other">โครงการใหม่ (แหล่งเงินอื่น): {r.blockName.slice(0, 50)}</option>
          </select>
        )}
        {c.target !== 'skip' && (
          <select value={c.group} onChange={(e) => onChange({ group: e.target.value })} aria-label="กลุ่มงาน">
            <option value="">— กลุ่มงาน —</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        )}
        {groupDiff && <span className="tag tag-warn">กิจกรรมนี้อยู่กับกลุ่มอื่นในระบบ (ไม่ย้ายกลุ่มให้)</span>}
        {c.target.startsWith('item:') && m.score > 0 && m.score < 0.8 && c.target === `item:${m.itemId}` && <span className="tag tag-warn">คะแนนจับคู่ต่ำ โปรดตรวจ</span>}
      </td>
    </tr>
  );
}
