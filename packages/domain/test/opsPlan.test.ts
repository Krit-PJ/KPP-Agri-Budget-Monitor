import { describe, expect, it } from 'vitest';
import { matchOpsRows, opsBlockProject, opsIsOtherFund, opsSheetGroup, parseOpsDate, parseOpsSheet } from '../src/index';

describe('parseOpsDate (ปีงบ 2570)', () => {
  const p = (v: unknown) => parseOpsDate(v, 2570);
  it('reads common Thai formats', () => {
    expect(p('15 ม.ค. 70')).toMatchObject({ start: '2027-01-15', end: '2027-01-15', flags: [] });
    expect(p('23 ธ.ค. 2569')).toMatchObject({ start: '2026-12-23' });
    expect(p('15 มค 70')).toMatchObject({ start: '2027-01-15' });
    expect(p('24 ธค 69')).toMatchObject({ start: '2026-12-24' });
    expect(p('23- 25 พ.ย. 69')).toMatchObject({ start: '2026-11-23', end: '2026-11-25' });
    expect(p('มี.ค. 70')).toMatchObject({ start: '2027-03-01', end: '2027-03-31' });
  });
  it('fills a missing year from the fiscal year and fixes wrong years', () => {
    expect(p('29 มกราคม')).toMatchObject({ start: '2027-01-29' });
    expect(p('22 ธันวาคม')).toMatchObject({ start: '2026-12-22' });
    const w = p('11-12 ม.ค. 69');
    expect(w).toMatchObject({ start: '2027-01-11', end: '2027-01-12' });
    expect(w.flags.join()).toContain('แก้ปี 69→70');
  });
  it('handles Excel serials misread as 1970 and multi-session text', () => {
    const e = p(25602); // Excel อ่าน 3/2/70 เป็น 3 ก.พ. 1970
    expect(e.start).toBe('2027-02-03');
    expect(e.flags.join()).toContain('Excel');
    const m = p('ครั้งที่ 1 วันที่ 29 ธ.ค. 69\nครั้งที่ 2 วันที่ 4 ก.พ. 69');
    expect(m).toMatchObject({ start: '2026-12-29', end: '2027-02-04' });
    expect(m.flags).toContain('หลายวัน/หลายครั้ง');
    expect(p('ขึ้นอยู่กับ ธกส')).toMatchObject({ start: '', text: 'ขึ้นอยู่กับ ธกส' });
    expect(p('')).toMatchObject({ start: '', flags: [] });
  });
});

const SHEET: unknown[][] = [
  ['แผนปฏิบัติงานโครงการ และรายละเอียดการจัดสรรงบประมาณรายจ่ายประจำปีงบประมาณ พ.ศ.2570'],
  ['(โครงการตามตัวชี้วัด) ครั้งที่ 1'],
  ['ลำดับ', 'โครงการ/กิจกรรม/ขั้นตอน', 'หน่วยเบิกจ่าย/ผู้รับผิดชอบโครงการ', 'งบประมาณ\n(บาท)', 'วันที่ดำเนินการ คก.'],
  ['1', 'โครงการส่งเสริมการดำเนินงานโครงการอันเนื่องมาจากพระราชดำริ', 'นายทดสอบ หนึ่ง\nนางทดสอบ สอง', 48000, ''],
  ['', '1.1.1 การดำเนินการคลินิกเกษตรเคลื่อนที่', '', '', ''],
  ['', '1) จัดคลินิกเกษตรเคลื่อนที่ ไตรมาส 1', 'จังหวัด', 20000, '23 ธ.ค. 2569'],
  ['', '2) จัดคลินิกเกษตรเคลื่อนที่ ไตรมาส 2', 'จังหวัด', 20000, '17 ก.พ. 2570'],
  ['', '1.1 จัดทำผังแปลงดิจิทัลที่ขึ้นทะเบียนใหม่หรือปรับปรุงทะเบียนเกษตรกร', '', '', ''],
  ['', 'ในปี 2568 - 2570', 'จังหวัด', 792, '31 ม.ค. 70'],
  ['', '- เวทีแลกเปลี่ยนเรียนรู้ระดับอำเภอ', 'จังหวัด', 14500, '1 ธ.ค. 69'],
  ['', '(District Workshop : DW)', '', '', ''],
  ['', 'งบรายจ่ายอื่น (ค่าใช้จ่ายในการเพิ่มประสิทธิภาพ)', '', 117500, ''],
  ['2', 'โครงการเพิ่มศักยภาพการปลูกข้าว (Thai Rice GCF)', 'นายทดสอบ สาม', 30000, ''],
  ['', '1. ค่าใช้จ่ายอบรม Basic CST', 'จังหวัด', 30000, 'แผน ม.ค. 70'],
];

describe('parseOpsSheet / match', () => {
  const rows = parseOpsSheet('กลุ่มอารักขาพืช', SHEET, 2570);
  it('reads province rows, joins wrapped names, skips sub-totals, keeps owners', () => {
    expect(rows.map((r) => [r.name, r.amountSatang])).toEqual([
      ['จัดคลินิกเกษตรเคลื่อนที่ ไตรมาส 1', 2_000_000],
      ['จัดคลินิกเกษตรเคลื่อนที่ ไตรมาส 2', 2_000_000],
      ['จัดทำผังแปลงดิจิทัลที่ขึ้นทะเบียนใหม่หรือปรับปรุงทะเบียนเกษตรกร ในปี 2568 - 2570', 79_200],
      ['เวทีแลกเปลี่ยนเรียนรู้ระดับอำเภอ (District Workshop : DW)', 1_450_000],
      ['ค่าใช้จ่ายอบรม Basic CST', 3_000_000],
    ]);
    expect(rows[0]).toMatchObject({ blockNo: '1', owner: 'นายทดสอบ หนึ่ง, นางทดสอบ สอง', row: 6 });
    expect(opsIsOtherFund(rows[4].blockName)).toBe(true);
  });
  it('matches one-to-one and keeps quarter numbers apart', () => {
    const items = [
      { id: 'q1', name: '1.1.1) จัดคลินิกเกษตรเคลื่อนที่ ไตรมาส 1', amountSatang: 2_000_000, isLeaf: true, kind: 'ITEM' as const, seq: 3, projectSeq: 1 },
      { id: 'q2', name: '1.1.2) จัดคลินิกเกษตรเคลื่อนที่ ไตรมาส 2', amountSatang: 2_000_000, isLeaf: true, kind: 'ITEM' as const, seq: 4, projectSeq: 1 },
      { id: 'map', name: '1.1) จัดทำผังแปลงเกษตรกรรมดิจิทัลที่ขึ้นทะเบียนใหม่หรือปรับปรุงทะเบียนเกษตรกร ในปี 2568 - 2570', amountSatang: 1_806_500, isLeaf: true, kind: 'ITEM' as const, seq: 5, projectSeq: 1 },
      { id: 'p1', name: 'โครงการส่งเสริมการดำเนินงานโครงการอันเนื่องมาจากพระราชดำริ', amountSatang: 0, isLeaf: false, kind: 'PROJECT' as const, seq: 1, projectSeq: 1 },
    ];
    const m = matchOpsRows(rows, items);
    expect(m.map((x) => x.itemId)).toEqual(['q1', 'q2', 'map', null, null]);
    expect(opsBlockProject(rows, m, 3, items)).toBe('p1');
    expect(opsBlockProject(rows, m, 4, items)).toBe('');
  });
  it('maps sheets to workgroups by name', () => {
    const g = [{ id: 'a', name: 'กลุ่มยุทธศาสตร์และสารสนเทศ' }, { id: 'b', name: 'กลุ่มอารักขาพืช' }];
    expect(opsSheetGroup('กลุ่มยุทธศาสตร์', g)).toBe('a');
    expect(opsSheetGroup('กลุ่มอารักขาพืช', g)).toBe('b');
    expect(opsSheetGroup('จัดสรรงบ ', g)).toBe('');
  });
});

describe('detectPlanFileKind', () => {
  it('tells the provincial ops plan from the DOAE คง.2 form', async () => {
    const { detectPlanFileKind } = await import('../src/index');
    expect(detectPlanFileKind([{ name: 'กลุ่มอารักขาพืช', rows: SHEET }])).toBe('OPS');
    expect(detectPlanFileKind([{ name: 'รวมข้อมูล', rows: [['แบบ คง. 2'], ['แผนงาน - โครงการ - กิจกรรม - วิธีการดำเนินงาน', 'หน่วยนับ', 'รายละเอียดงบประมาณ'], ['ปริมาณงาน', 'งบประมาณ']] }])).toBe('PLAN');
    expect(detectPlanFileKind([{ name: 'x', rows: [['a', 'b']] }])).toBe('UNKNOWN');
  });
});
