/**
 * แผนปฏิบัติงานโครงการและรายละเอียดการจัดสรรงบประมาณของจังหวัด (ไฟล์ Excel แยก sheet ตามกลุ่มงาน)
 * อ่านรายการระดับ "จังหวัด" + งบ + วันที่ดำเนินการ แล้วจับคู่กับกิจกรรมในแผนของกรมที่นำเข้าไว้ (ADR-013)
 */
import { fiscalYearRange, isValidYmd } from './dates';
import type { PlanItem } from './types';

export interface OpsDate {
  /** วันแรก/วันสุดท้าย (ISO) — ว่างถ้าอ่านไม่ได้ */
  start: string;
  end: string;
  /** ข้อความเดิมในไฟล์ */
  text: string;
  /** ข้อสังเกตให้ผู้ตรวจ เช่น "แก้ปี 69→70" */
  flags: string[];
}

export interface OpsRow {
  sheet: string;
  /** แถวใน Excel (เริ่ม 1) */
  row: number;
  blockNo: string;
  blockName: string;
  /** ชื่อผู้รับผิดชอบโครงการ (บรรทัดละคน) */
  owner: string;
  /** หัวข้อเหนือรายการ (ช่วยตรวจ) */
  context: string;
  name: string;
  /** หน่วยเบิกจ่ายตามไฟล์ เช่น "จังหวัด" */
  payer: string;
  amountSatang: number;
  date: OpsDate;
}

const MONTHS: Array<[RegExp, number]> = [
  [/^(ม\.?ค\.?|มกรา(คม)?)$/, 1], [/^(ก\.?พ\.?|กุมภา(พันธ์)?)$/, 2], [/^(มี\.?ค\.?|มีนา(คม)?)$/, 3], [/^(เม\.?ย\.?|เมษา(ยน)?)$/, 4],
  [/^(พ\.?ค\.?|พฤษภา(คม)?)$/, 5], [/^(มิ\.?ย\.?|มิถุนา(ยน)?)$/, 6], [/^(ก\.?ค\.?|กรกฎา(คม)?)$/, 7], [/^(ส\.?ค\.?|สิงหา(คม)?)$/, 8],
  [/^(ก\.?ย\.?|กันยา(ยน)?)$/, 9], [/^(ต\.?ค\.?|ตุลา(คม)?)$/, 10], [/^(พ\.?ย\.?|พฤศจิกา(ยน)?)$/, 11], [/^(ธ\.?ค\.?|ธันวา(คม)?)$/, 12],
];
const MONTH_RE = /(ม\.?\s?ค\.?|มกราคม|ก\.?\s?พ\.?|กุมภาพันธ์|มี\.?\s?ค\.?|มีนาคม|เม\.?\s?ย\.?|เมษายน|พ\.?\s?ค\.?|พฤษภาคม|มิ\.?\s?ย\.?|มิถุนายน|ก\.?\s?ค\.?|กรกฎาคม|ส\.?\s?ค\.?|สิงหาคม|ก\.?\s?ย\.?|กันยายน|ต\.?\s?ค\.?|ตุลาคม|พ\.?\s?ย\.?|พฤศจิกายน|ธ\.?\s?ค\.?|ธันวาคม)/;

function monthOf(s: string): number {
  const t = s.replace(/\s/g, '');
  return MONTHS.find(([re]) => re.test(t))?.[1] ?? 0;
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const thaiToArabic = (s: string) => s.replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0e50));

/**
 * แปลงข้อความวันที่ดำเนินการเป็นช่วงวันที่ในปีงบประมาณ
 * รองรับ "15 ม.ค. 70", "23- 25 พ.ย. 69", "มี.ค. 70", "29 มกราคม" (ไม่มีปี), เลขวันที่ของ Excel
 * และแก้ปีที่พิมพ์ผิดให้อยู่ในปีงบ (เช่น "ม.ค. 69" ในปีงบ 2570 → ม.ค. 2570) พร้อมติดธง
 */
export function parseOpsDate(raw: unknown, fiscalYear: number): OpsDate {
  const text = raw == null ? '' : typeof raw === 'number' ? String(raw) : String(raw).replace(/\s+/g, ' ').trim();
  const out: OpsDate = { start: '', end: '', text, flags: [] };
  if (!text) return out;
  const { start: fyStart, end: fyEnd } = fiscalYearRange(fiscalYear);
  const ceFy = fiscalYear - 543;
  /** ปี ค.ศ. ที่ถูกต้องของเดือน m ในปีงบ */
  const yearFor = (m: number) => (m >= 10 ? ceFy - 1 : ceFy);
  const fix = (y: number | null, m: number, d: number): string => {
    let yy = y ?? yearFor(m);
    if (y == null) out.flags.push('ไม่ระบุปี ใช้ปีงบประมาณ');
    let s = iso(yy, m, d);
    if (s < fyStart || s > fyEnd) {
      const fixed = yearFor(m);
      out.flags.push(`แก้ปี ${(yy + 543) % 100}→${(fixed + 543) % 100}`);
      yy = fixed;
      s = iso(yy, m, d);
    }
    return isValidYmd(yy, m, d) ? s : '';
  };

  // เลขวันที่ของ Excel (Excel อ่าน "3/2/70" เป็น ค.ศ. 1970) → ใช้วัน/เดือน และถือว่าปีเป็น พ.ศ. 2 หลัก
  if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
    const t = new Date(Date.UTC(1899, 11, 30) + raw * 86400000);
    let y = t.getUTCFullYear();
    if (y < 2000) { y = 2500 + (y % 100) - 543; out.flags.push('Excel แปลงวันที่ผิด (ค.ศ. 19xx)'); }
    const s = fix(y, t.getUTCMonth() + 1, t.getUTCDate());
    out.start = s; out.end = s;
    return out;
  }
  // ISO (บาง sheet เก็บเป็นวันที่จริง)
  const isoM = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (isoM) {
    let y = Number(isoM[1]);
    if (y > 2400) y -= 543;
    if (y < 2000) { y = 2500 + (y % 100) - 543; out.flags.push('Excel แปลงวันที่ผิด (ค.ศ. 19xx)'); }
    const s = fix(y, Number(isoM[2]), Number(isoM[3]));
    out.start = s; out.end = s;
    return out;
  }

  // ข้อความ: หา "วัน(-วัน) เดือน (ปี)" ทุกตำแหน่ง
  const t = thaiToArabic(text);
  const re = new RegExp(`(?:(\\d{1,2})\\s*(?:-|–|ถึง)\\s*)?(\\d{1,2})?\\s*${MONTH_RE.source}\\s*(?:พ\\.?ศ\\.?)?\\s*(\\d{2,4})?`, 'g');
  const dates: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const mon = monthOf(m[3]);
    if (!mon) continue;
    let y: number | null = null;
    if (m[4]) {
      const n = Number(m[4]);
      y = n < 100 ? 2500 + n - 543 : n > 2400 ? n - 543 : n;
    }
    const d2 = m[2] ? Number(m[2]) : 0;
    const d1 = m[1] ? Number(m[1]) : d2;
    if (!d2) {
      // เดือนอย่างเดียว → ทั้งเดือน
      const a = fix(y, mon, 1);
      if (a) { dates.push(a, iso(Number(a.slice(0, 4)), mon, lastDay(Number(a.slice(0, 4)), mon))); out.flags.push('ระบุเฉพาะเดือน'); }
      continue;
    }
    const a = fix(y, mon, d1);
    const b = fix(y, mon, d2);
    if (a) dates.push(a);
    if (b && b !== a) dates.push(b);
  }
  if (dates.length) {
    dates.sort();
    out.start = dates[0];
    out.end = dates[dates.length - 1];
    const distinct = text.match(new RegExp(MONTH_RE.source, 'g'))?.length ?? 0;
    if (distinct > 1) out.flags.push('หลายวัน/หลายครั้ง');
    if (/[ก-๙a-zA-Z]{6,}/.test(t.replace(new RegExp(MONTH_RE.source, 'g'), '').replace(/วันที่|ครั้งที่|แผน/g, ''))) out.flags.push('มีข้อความประกอบ');
  } else {
    out.flags.push('อ่านวันที่ไม่ได้');
  }
  out.flags = [...new Set(out.flags)];
  return out;
}

/* ------------------------------ อ่าน workbook ------------------------------ */

const NUMBERED = /^\s*(\(?\d+(\.\d+)*\)?[.)]?|[-–•]|\(\d+\))\s*/;
const PERSON = /(นาย|นาง|น\.ส\.|นางสาว|ว่าที่)/;

function cell(v: unknown): string {
  return v == null ? '' : String(v).replace(/\r/g, '').trim();
}
function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = cell(v).replace(/[,\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

/** ปีงบประมาณจากหัวเอกสาร ("…ปีงบประมาณ พ.ศ.2570") */
export function opsFiscalYear(rows: unknown[][]): number | null {
  for (const r of rows.slice(0, 6)) for (const c of r) {
    const m = /ปีงบประมาณ\s*(?:พ\.?ศ\.?)?\s*(25\d\d)/.exec(cell(c));
    if (m) return Number(m[1]);
  }
  return null;
}

/** อ่านหนึ่ง sheet — คืนเฉพาะรายการที่มีหน่วยเบิกจ่ายและงบ (แถวรวมของโครงการ/หมวดงบข้าม) */
export function parseOpsSheet(name: string, rows: unknown[][], fiscalYear: number): OpsRow[] {
  // แถวหัวตาราง: มีช่อง "งบประมาณ…" และช่อง "โครงการ/กิจกรรม…" แยกกัน (ไม่ใช่ชื่อเอกสารที่มีทั้งสองคำ)
  const h = rows.findIndex((r) => r.some((c) => /^งบประมาณ/.test(cell(c))) && r.some((c) => /^(โครงการ|กิจกรรม|ลำดับ)/.test(cell(c))));
  if (h < 0) return [];
  const head = rows[h].map(cell);
  const col = (re: RegExp, fb: number) => { const i = head.findIndex((c) => re.test(c)); return i >= 0 ? i : fb; };
  const cName = col(/โครงการ|กิจกรรม/, 1);
  const cPayer = col(/หน่วยเบิกจ่าย|ผู้รับผิดชอบ/, 2);
  const cAmt = col(/งบประมาณ/, 3);
  const cDate = col(/วันที่/, 4);
  const out: OpsRow[] = [];
  let blockNo = '';
  let blockName = '';
  let owner = '';
  let context = '';
  type Prev = { text: string; amount: boolean; item: boolean; block: boolean };
  let prev = null as Prev | null;
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const seq = cell(r[0]);
    const text = cell(r[cName]).replace(/\s+/g, ' ').trim();
    const payer = cell(r[cPayer]);
    const amt = num(r[cAmt]);
    if (!text && !payer && amt == null) { prev = null; continue; }
    if (/^\d+$/.test(seq) && text) {
      blockNo = seq; blockName = text; owner = payer.split('\n').map((s) => s.trim()).filter(Boolean).join(', '); context = '';
      prev = { text, amount: amt != null, item: false, block: true };
      continue;
    }
    // ผู้รับผิดชอบที่อยู่ในแถวกิจกรรม (บาง sheet)
    if (payer && PERSON.test(payer) && amt == null && !owner) owner = payer.split('\n').map((s) => s.trim()).filter(Boolean).join(', ');
    const isItem = !!payer && !PERSON.test(payer) && amt != null && amt > 0;
    if (isItem) {
      let nm = text;
      // บรรทัดต่อของชื่อที่ขึ้นบรรทัดใหม่ (ชื่ออยู่แถวบน งบอยู่แถวนี้)
      if (nm && !NUMBERED.test(nm) && prev && !prev.amount && !prev.block && prev.text) nm = `${prev.text} ${nm}`;
      out.push({
        sheet: name, row: i + 1, blockNo, blockName, owner, context, name: nm.replace(NUMBERED, '').trim() || nm, payer,
        amountSatang: Math.round(amt * 100), date: parseOpsDate(r[cDate], fiscalYear),
      });
      prev = { text: nm, amount: true, item: true, block: false };
      continue;
    }
    // บรรทัดต่อท้ายชื่อรายการ เช่น "(District Workshop : DW)", "ระดับจังหวัด"
    if (text && prev?.item && !payer && amt == null && !NUMBERED.test(text) && !/^(กิจกรรม|โครงการ|งบ)/.test(text)) {
      const last = out[out.length - 1];
      last.name = `${last.name} ${text}`;
      prev = { text: `${prev.text} ${text}`, amount: true, item: true, block: false };
      continue;
    }
    if (text && amt == null) context = text.replace(NUMBERED, '').trim();
    prev = { text, amount: amt != null, item: false, block: false };
  }
  return out;
}

/** sheet ที่เป็นข้อมูลของกลุ่มงาน (ข้าม sheet ซ่อน/สรุป — ผู้เรียกส่งเฉพาะ sheet ที่ต้องการ) */
export function parseOpsWorkbook(sheets: Array<{ name: string; rows: unknown[][] }>, fallbackFy: number): { fiscalYear: number; rows: OpsRow[] } {
  const fy = sheets.map((s) => opsFiscalYear(s.rows)).find((x) => x) ?? fallbackFy;
  return { fiscalYear: fy, rows: sheets.flatMap((s) => parseOpsSheet(s.name, s.rows, fy)) };
}

/* -------------------------------- จับคู่ -------------------------------- */

/** ชื่อสำหรับเทียบ: ตัดเลขข้อ/สัญลักษณ์/ช่องว่าง เก็บตัวเลขในชื่อไว้ (ไตรมาส 1 ≠ ไตรมาส 2) */
export function opsNorm(s: string): string {
  return thaiToArabic(String(s ?? ''))
    .replace(NUMBERED, '')
    .replace(/[\s()（）.\-–:,"“”'‘’/]+/g, '')
    .toLowerCase();
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}
/** ความคล้ายของชื่อ 0–1 (Dice coefficient บน bigram) */
export function opsSimilarity(a: string, b: string): number {
  const x = opsNorm(a);
  const y = opsNorm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = bigrams(x);
  const B = bigrams(y);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) ?? 0);
  const dice = (2 * inter) / Math.max(1, x.length - 1 + y.length - 1);
  // ชื่อหนึ่งเป็นส่วนหนึ่งของอีกชื่อ (เช่นมีคำต่อท้าย "(เจ้าหน้าที่)")
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const contain = short.length >= 12 && short.length >= long.length * 0.7 && long.includes(short) ? 0.92 : 0;
  return Math.max(dice, contain);
}

export interface OpsMatch {
  /** ดัชนีของแถวใน rows */
  index: number;
  itemId: string | null;
  score: number;
  /** ผู้สมัครอันดับต้น (ให้ผู้ใช้เลือกเปลี่ยน) */
  candidates: Array<{ itemId: string; score: number }>;
}

export const OPS_MATCH_MIN = 0.62;

/**
 * จับคู่แบบหนึ่งต่อหนึ่ง: เรียงคู่ตามคะแนน (ชื่อ + งบตรง) แล้วเลือกคู่ที่ดีที่สุดก่อน
 * ชื่อเหมือนกันแต่ตัวเลขต่าง (ไตรมาส 1/2) จะไม่ถูกจับซ้ำ
 */
export function matchOpsRows(
  rows: OpsRow[],
  items: Array<Pick<PlanItem, 'id' | 'name' | 'amountSatang' | 'isLeaf'> & { workgroupId?: string }>,
  groupOfSheet: (sheet: string) => string = () => '',
): OpsMatch[] {
  const leaves = items.filter((i) => i.isLeaf);
  const pairs: Array<{ r: number; id: string; s: number }> = [];
  const cands: OpsMatch['candidates'][] = rows.map(() => []);
  rows.forEach((row, r) => {
    for (const it of leaves) {
      const sim = opsSimilarity(row.name, it.name);
      if (sim < 0.35) continue;
      const amt = Number(it.amountSatang) === row.amountSatang ? 0.08 : Number(it.amountSatang) > row.amountSatang ? 0.02 : -0.05;
      // รายการที่กลุ่มงานอื่นรับผิดชอบอยู่แล้ว ลดคะแนน (sheet = กลุ่มงาน)
      const g = groupOfSheet(row.sheet);
      const grp = g && it.workgroupId && it.workgroupId !== g ? -0.15 : 0;
      const s = Math.min(1, sim + amt + grp);
      pairs.push({ r, id: it.id, s });
      cands[r].push({ itemId: it.id, score: Math.round(s * 100) / 100 });
    }
    cands[r].sort((a, b) => b.score - a.score);
    cands[r] = cands[r].slice(0, 6);
  });
  pairs.sort((a, b) => b.s - a.s);
  const usedR = new Set<number>();
  const usedI = new Set<string>();
  const out: OpsMatch[] = rows.map((_, index) => ({ index, itemId: null, score: 0, candidates: cands[index] }));
  for (const p of pairs) {
    if (p.s < OPS_MATCH_MIN) break;
    if (usedR.has(p.r) || usedI.has(p.id)) continue;
    usedR.add(p.r); usedI.add(p.id);
    out[p.r].itemId = p.id;
    out[p.r].score = Math.round(p.s * 100) / 100;
  }
  return out;
}

/** แหล่งเงินอื่น (ไม่ใช่งบกรม) — ใช้แยกโครงการ เช่น Thai Rice GCF */
export function opsIsOtherFund(blockName: string): boolean {
  return /GCF|กองทุน|เงินกู้|ธ\.?ก\.?ส|เงินนอกงบ|Climate Fund/i.test(blockName);
}

/** sheet → กลุ่มงาน (ชื่อ sheet เป็นส่วนต้นของชื่อกลุ่ม เช่น "กลุ่มยุทธศาสตร์" → "กลุ่มยุทธศาสตร์และสารสนเทศ") */
export function opsSheetGroup(sheet: string, groups: Array<{ id: string; name: string }>): string {
  const n = opsNorm(sheet);
  if (!n) return '';
  const exact = groups.find((g) => opsNorm(g.name) === n);
  if (exact) return exact.id;
  const pre = groups.filter((g) => opsNorm(g.name).startsWith(n) || n.startsWith(opsNorm(g.name)));
  return pre.length === 1 ? pre[0].id : '';
}

/**
 * หัวข้อโครงการในแผนสำหรับรายการใหม่ของ block: ชื่อโครงการตรงกัน (≥0.85)
 * หรือโครงการที่รายการอื่นใน block เดียวกันจับคู่ได้มากที่สุด; ไม่พบ = ต้องสร้างโครงการใหม่
 */
export function opsBlockProject(
  rows: OpsRow[], matches: OpsMatch[], index: number,
  items: Array<Pick<PlanItem, 'id' | 'name' | 'kind' | 'seq' | 'projectSeq'>>,
): string {
  const row = rows[index];
  const projects = items.filter((i) => i.kind === 'PROJECT');
  const byName = projects.map((p) => ({ p, s: opsSimilarity(row.blockName, p.name) })).sort((a, b) => b.s - a.s)[0];
  if (byName && byName.s >= 0.85) return byName.p.id;
  const count = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.sheet !== row.sheet || r.blockNo !== row.blockNo || !matches[i].itemId) return;
    const it = items.find((x) => x.id === matches[i].itemId);
    if (it) count.set(Number(it.projectSeq), (count.get(Number(it.projectSeq)) ?? 0) + 1);
  });
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? projects.find((p) => Number(p.seq) === best[0])?.id ?? '' : '';
}

/**
 * ชนิดไฟล์แผน: OPS = แผนปฏิบัติงานจังหวัด (มีคอลัมน์หน่วยเบิกจ่าย/วันที่ดำเนินการ, แยก sheet ตามกลุ่ม)
 * PLAN = แบบ คง.2 ของกรม (รายการ/หน่วยนับ/ปริมาณงาน/งบประมาณ) — ใช้พาไปยังหน้านำเข้าที่ถูกต้อง
 */
export function detectPlanFileKind(sheets: Array<{ name: string; rows: unknown[][] }>, fiscalYear = 2570): 'OPS' | 'PLAN' | 'UNKNOWN' {
  const head = (rows: unknown[][]) => rows.slice(0, 20).map((r) => r.map(cell).join(' | ')).join('\n');
  const ops = sheets.some((s) => /หน่วยเบิกจ่าย|วันที่ดำเนินการ/.test(head(s.rows)) && parseOpsSheet(s.name, s.rows, fiscalYear).length > 0);
  if (ops) return 'OPS';
  const plan = sheets.some((s) => { const h = head(s.rows); return /แบบ\s*คง\.?\s*2/.test(h) || (/หน่วยนับ/.test(h) && /ปริมาณ/.test(h)); });
  return plan ? 'PLAN' : 'UNKNOWN';
}
