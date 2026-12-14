import { useEffect, useId, useMemo, useState } from 'react';
import {
  areaName, bahtText, formatMoneyPlain, formatThaiDate, formatThaiDateLong, MEMO_KIND_LABEL, memoDefaultSubject, memoDocNo, withMemoKind, memoOverrideStale, memoParagraphs, memoRemaining,
  todayBangkok, validateMemo, type EntryActivity, type MemoContext, type MemoData, type MemoField, type MemoRecord, type SessionUser,
} from '@kpp/domain';
import { ApiError, call, newKey } from '../../api/client';
import { Async, ErrorBox, Sheet, bahtInputToSatang, useApi, useLookups, useSubmit, useToast } from '../../components/ui';
import { ThaiDatePicker } from '../../components/ThaiDatePicker';
import { MemoDocument, printMemo } from '../../components/MemoDocument';
import { useWork } from '../../components/WorkContext';
import { DocViewer } from '../../components/DocViewer';
import { Link } from 'react-router-dom';

/**
 * จัดทำบันทึกข้อความ "ตรวจสอบเอกสารเพื่อขอเบิกเงินราชการ"
 * ช่องสีเหลือง = เจ้าหน้าที่กรอก · ช่องสีฟ้า = ระบบเติมให้ (คำนวณจากงบของกิจกรรม)
 */
export function MemoEditor({ e, user, existing, onSaved, onClose }: {
  e: EntryActivity; user: SessionUser; existing?: MemoRecord; onSaved: (m: MemoRecord) => void; onClose: () => void;
}) {
  const s = useApi('memos.context', { projectId: e.projectId, activityId: e.activityId }, [e.activityId]);
  if (!s.data) {
    return (
      <div className="memo-ws" role="dialog" aria-modal="true" aria-label="จัดทำบันทึกข้อความ">
        <header className="ws-head"><div className="ws-title"><strong>จัดทำบันทึกข้อความ</strong></div><button type="button" className="btn btn-ghost btn-sm ws-close" onClick={onClose}>ปิด</button></header>
        <div style={{ padding: 'var(--s5)' }}><Async s={s} lines={8}>{() => null}</Async></div>
      </div>
    );
  }
  return <Editor ctx={s.data} e={e} user={user} existing={existing} onSaved={onSaved} onClose={onClose} />;
}

type CheckKey = 'ok' | 'returnFix' | 'forward';

function Editor({ ctx, e, user: _user, existing, onSaved, onClose }: {
  ctx: MemoContext; e: EntryActivity; user: SessionUser; existing?: MemoRecord; onSaved: (m: MemoRecord) => void; onClose: () => void;
}) {
  const l = useLookups();
  const toast = useToast();
  const ids = useId();
  const unitName = (id: string) => areaName(l.units.find((u) => u.id === id));
  const refNameOf = (unitId: string) => ctx.units.find((u) => u.id === unitId)?.name.replace(/^ระดับจังหวัด.*/, '') ?? '';
  const w = useWork();
  const initUnit = e.units.length === 1 ? e.units[0].unitId : e.units.some((x) => x.unitId === w.u) ? w.u : '';
  const [unitId, setUnitId] = useState(existing?.unitId ?? initUnit);
  const [d, setD] = useState<MemoData>(() => existing ? { ...existing.data } : { ...ctx.draft, refFrom: refNameOf(initUnit) });
  const [amt, setAmtRaw] = useState(existing ? formatMoneyPlain(existing.amountSatang) : '');
  const [editBody, setEditBody] = useState(!!existing?.data.bodyOverride?.length);
  const [confirm, setConfirm] = useState(false);
  const [tab, setTab] = useState<'form' | 'view'>('form');
  const [hideForm, setHideForm] = useState(false);
  const [guide, setGuide] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [reason, setReason] = useState('');
  const [key] = useState(() => newKey('memo'));
  const setAmt = (v: string) => { setDirty(true); setAmtRaw(v); };
  const { busy, error, run, setError } = useSubmit();
  const saveHead = () => void run(async () => {
    await call('memos.saveHead', { projectId: e.projectId, head: d.head, fax: d.fax });
    toast('บันทึกผู้ลงนาม (หัวหน้ากลุ่ม/ผู้รักษาการ) และโทรศัพท์เป็นค่าประจำกลุ่มแล้ว');
  });

  const satang = bahtInputToSatang(amt) ?? 0;
  const data: MemoData = useMemo(() => ({ ...d, requestSatang: satang }), [d, satang]);
  const remaining = memoRemaining(data);
  const unit = e.units.find((u) => u.unitId === unitId);
  const unitLeft = unit ? unit.budget - unit.used + (existing && existing.unitId === unitId ? existing.amountSatang : 0) : 0;
  const stale = memoOverrideStale(data);
  // ADR-012: เจ้าหน้าที่ของกลุ่มแก้ได้ทุกช่อง (ยอดเงินเปลี่ยนต้องระบุเหตุผล)
  const lockedMoney = false;
  const amountChanged = !!existing && existing.amountSatang !== satang;
  const kind = d.kind ?? 'DISBURSE';
  const verb = kind === 'BORROW' ? 'ขอยืม' : 'ขอเบิก';
  const setDirtyD: typeof setD = (u) => { setDirty(true); setD(u); };
  const set = <K extends keyof MemoData>(k: K, v: MemoData[K]) => { setDirty(true); setD((c) => ({ ...c, [k]: v })); };
  const close = () => { if (!dirty || window.confirm('ปิดโดยไม่บันทึก? ข้อมูลที่กรอกจะหายไป')) onClose(); };
  // ล็อกการเลื่อนหน้าหลังขณะเปิด + Esc เพื่อปิด
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && !confirm && !document.querySelector('.tdp-pop')) close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  const setHead = (k: keyof MemoData['head'], v: string) => setDirtyD((c) => ({ ...c, head: { ...c.head, [k]: v } }));
  const toggle = (k: CheckKey) => setDirtyD((c) => {
    const on = !c.checks[k];
    const checks = { ...c.checks, [k]: on };
    // ถูกต้องตามคู่มือ กับ ส่งคืนแก้ไข เลือกได้อย่างใดอย่างหนึ่ง
    if (on && k === 'ok') checks.returnFix = false;
    if (on && k === 'returnFix') checks.ok = false;
    return { ...c, checks };
  });

  // เปลี่ยนพื้นที่ → เติม "ของอำเภอ…" ให้ ถ้ายังไม่ได้พิมพ์เอง
  useEffect(() => {
    if (existing) return;
    setD((c) => (!c.refFrom || ctx.units.some((u) => u.name === c.refFrom) ? { ...c, refFrom: refNameOf(unitId) } : c));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitId]);

  const problems = (): string[] => {
    const p = validateMemo(data);
    if (!unitId) p.unshift('เลือกอำเภอ/พื้นที่ที่ใช้งบ');
    if (!data.checks.ok && !data.checks.returnFix) p.push('เลือกผลการตรวจสอบ: ถูกต้องตามคู่มือโครงการ หรือ ส่งคืนแก้ไข');
    if (data.budgetCode && !/^\d{20}$/.test(data.budgetCode)) p.push('รหัสงบประมาณต้องเป็นตัวเลข 20 หลัก');
    if (data.mainActivityCode && !/^\d{17}$/.test(data.mainActivityCode)) p.push('รหัสกิจกรรมหลักต้องเป็นตัวเลข 17 หลัก');
    if (stale) p.push('ข้อความที่แก้เองมียอดเงินไม่ตรงกับยอดล่าสุด — กด "ใช้ข้อความอัตโนมัติ" หรือแก้ตัวเลข');
    return p;
  };

  const review = () => {
    const p = problems();
    if (p.length) { setTab('form'); return setError(new ApiError('VALIDATION_FAILED', p.join(' · '))); }
    setError(null);
    setConfirm(true);
  };

  const save = () => void run(async () => {
    const rec = existing
      ? await call('memos.update', { id: existing.id, version: existing.version, data, reason: reason || undefined })
      : await call('memos.create', { projectId: e.projectId, activityId: e.activityId, unitId, data, idempotencyKey: key });
    setConfirm(false);
    toast(existing ? `บันทึกฉบับแก้ไขครั้งที่ ${rec.revision} แล้ว` : `บันทึกแล้ว — นับเป็นเบิกจ่าย ${formatMoneyPlain(rec.amountSatang)} บาท`);
    onSaved(rec);
  });

  const bodyText = (data.bodyOverride?.length ? data.bodyOverride : memoParagraphs(data)).join('\n');
  const field = (label: string, node: React.ReactNode, kind: 'staff' | 'auto', opts: { req?: boolean; wide?: boolean; hint?: string; f?: MemoField } = {}) => (
    <label className={`field fld-${kind} ${opts.wide ? 'wide' : ''}`} id={opts.f ? `mf-${opts.f}` : undefined}>
      <span className={opts.req ? 'req' : ''}>{label}</span>{node}{opts.hint && <span className="hint">{opts.hint}</span>}
    </label>
  );
  /** คลิกช่องบนหน้าเอกสาร → ไปที่ช่องในฟอร์ม (มือถือสลับไปแท็บกรอกข้อมูล) */
  const goField = (f: MemoField) => {
    const target = f === 'budget' || f === 'previous' || f === 'remaining' ? 'request' : f === 'fund' || f === 'projectName' || f === 'mainActivityName' || f === 'subActivityName' ? 'projectName' : f;
    setTab('form');
    setHideForm(false);
    setTimeout(() => {
      const el = document.getElementById(`mf-${target}`) ?? document.getElementById(`mf-${f}`);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('is-flash');
      void el.offsetWidth;
      el.classList.add('is-flash');
      el.querySelector<HTMLElement>('input:not([readonly]), select, textarea, button')?.focus({ preventScroll: true });
    }, 60);
  };

  const title = existing ? `แก้ไขบันทึกข้อความ ที่ ${existing.docNo}` : 'จัดทำบันทึกข้อความ';
  return (
    <div className="memo-ws" role="dialog" aria-modal="true" aria-label={title}>
      <header className="ws-head">
        <div className="ws-title">
          <strong>{title}</strong>
          <span className="xs muted">{e.activityName} · {e.projectName}</span>
        </div>
        <div className="segmented ws-tabs" role="tablist" aria-label="มุมมอง">
          <button type="button" role="tab" aria-selected={tab === 'form'} aria-pressed={tab === 'form'} onClick={() => setTab('form')}>กรอกข้อมูล</button>
          <button type="button" role="tab" aria-selected={tab === 'view'} aria-pressed={tab === 'view'} onClick={() => setTab('view')}>ดูเอกสาร</button>
        </div>
        <button type="button" className="btn btn-ghost btn-sm ws-close" onClick={close}>ปิด</button>
      </header>
      <div className={`ws-body tab-${tab} ${hideForm ? 'no-form' : ''}`}>
      <aside className="ws-form memo-form" aria-label="ฟอร์มกรอกข้อมูล">
        <p className="memo-legend" aria-label="ความหมายของสีช่อง">
          <span><i className="lg-staff" /> เจ้าหน้าที่กรอก</span>
          <span><i className="lg-auto" /> ระบบเติมให้</span>
          <span className="hint">คลิกข้อความบนหน้าเอกสารเพื่อไปที่ช่องนั้น</span>
        </p>
        {!ctx.profileComplete && (
          <p className="notice notice-warn">ข้อมูลผู้ลงนามยังไม่ครบ — <Link to="/admin/profile">กรอกคำนำหน้าและตำแหน่งที่ "ข้อมูลของฉัน"</Link></p>
        )}
        {!ctx.groupConfigured && (
          <p className="notice notice-warn">กลุ่มงานยังไม่ได้ตั้งค่าหัวบันทึก (ส่วนหน้าเลขที่/หัวหน้ากลุ่ม) — กรอกในช่องสีฟ้าด้านล่างได้ หรือ <Link to="/admin/profile">ดูการตั้งค่ากลุ่ม</Link></p>
        )}
        {existing && (
          <p className="notice">แก้ไขบันทึกเลขที่ <b>{existing.docNo}</b> (ฉบับที่ {existing.revision}) — บันทึกแล้วจะได้ฉบับที่ {existing.revision + 1}{' · แก้ได้ทุกช่อง หากแก้ยอดเงินต้องระบุเหตุผล และฉบับเดิมยังเก็บไว้ใน Drive'}</p>
        )}

        <fieldset>
          <legend><b className="step">1</b> หัวบันทึก</legend>
          <div className="kind-pick">
            <span id={`${ids}-kind`} className="kind-l">ประเภท</span>
            <div className="segmented" role="group" aria-labelledby={`${ids}-kind`}>
              {(['DISBURSE', 'BORROW'] as const).map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setDirtyD((c) => withMemoKind(c, k))}>{MEMO_KIND_LABEL[k]}เงินราชการ</button>
              ))}
            </div>
          </div>
          <div className="form-grid">
            {field('เรื่อง', (
              <input value={d.subject} onChange={(ev) => set('subject', ev.target.value)} maxLength={120} placeholder={memoDefaultSubject(kind)} />
            ), 'auto', { wide: true, f: 'subject', hint: 'เปลี่ยนตามประเภทให้อัตโนมัติ และพิมพ์แก้เองได้' })}
            {field('ส่วนราชการ', <input value={d.orgLine} onChange={(ev) => set('orgLine', ev.target.value)} />, 'auto', { wide: true, f: 'orgLine' })}
            {field('โทรศัพท์', <input value={d.fax} onChange={(ev) => set('fax', ev.target.value)} />, 'auto', { f: 'fax' })}
            {field('เรียน', <input value={d.to} onChange={(ev) => set('to', ev.target.value)} />, 'auto', { f: 'to' })}
            {field('ส่วนหน้าเลขที่', <input value={d.docPrefix} onChange={(ev) => set('docPrefix', ev.target.value)} placeholder="เช่น กพ 0009.3" readOnly={lockedMoney} />, 'auto')}
            {field('เลขที่หนังสือ', <input value={d.docNumber} onChange={(ev) => set('docNumber', ev.target.value.replace(/^\//, ''))} inputMode="numeric" placeholder="เลขที่ลงทะเบียนส่ง" required readOnly={lockedMoney} />, 'staff', { req: true, hint: `จะแสดงเป็น "ที่ ${memoDocNo(d) || '…'}"`, f: 'docNumber' })}
            {field('วันที่', (
              <ThaiDatePicker value={d.date} min="2020-01-01" max={todayBangkok()} today={todayBangkok()} disabled={lockedMoney}
                onPick={(v) => set('date', v)} buttonText={formatThaiDateLong(d.date) || 'เลือกวันที่'} />
            ), 'staff', { req: true, f: 'date' })}
          </div>
        </fieldset>

        <fieldset>
          <legend><b className="step">2</b> หนังสือที่ส่งเอกสารมา</legend>
          <div className="form-grid">
            {field('อำเภอ / พื้นที่ที่ใช้งบ', e.units.length === 1
              ? <input value={unitName(e.units[0].unitId)} readOnly />
              : (
                <select value={unitId} onChange={(ev) => setUnitId(ev.target.value)} required disabled={!!existing}>
                  <option value="">เลือกพื้นที่</option>
                  {e.units.map((u) => <option key={u.unitId} value={u.unitId}>{unitName(u.unitId)} (คงเหลือ {formatMoneyPlain(u.budget - u.used)})</option>)}
                </select>
              ), 'staff', { req: true })}
            {field('ตามหนังสือที่', <input value={d.refNo} onChange={(ev) => set('refNo', ev.target.value)} placeholder="เช่น กพ 0109/2269" />, 'staff', { f: 'refNo' })}
            {field('ลงวันที่', (
              <ThaiDatePicker value={d.refDate} min="2020-01-01" max={todayBangkok()} today={todayBangkok()}
                onPick={(v) => set('refDate', v)} buttonText={d.refDate ? formatThaiDateLong(d.refDate) : 'เลือกวันที่'}
                footer={(close) => <button type="button" className="btn btn-ghost btn-sm" onClick={() => { set('refDate', ''); close(); }}>ไม่ระบุ</button>} />
            ), 'staff', { f: 'refDate' })}
            {field('ของ', (
              <>
                <input value={d.refFrom} onChange={(ev) => set('refFrom', ev.target.value)} list={`${ids}-units`} placeholder="เช่น อำเภอเมืองกำแพงเพชร" />
                <datalist id={`${ids}-units`}>{ctx.units.map((u) => <option key={u.id} value={u.name} />)}</datalist>
              </>
            ), 'staff', { f: 'refFrom' })}
            {field(`${verb}เงินค่า`, (
              <>
                <input value={d.expense} onChange={(ev) => set('expense', ev.target.value)} list={`${ids}-exp`} placeholder="พิมพ์หรือเลือก เช่น ค่าจัดซื้อวัสดุสนับสนุน" required />
                <datalist id={`${ids}-exp`}>{ctx.expenseSuggestions.map((x) => <option key={x} value={x} />)}</datalist>
              </>
            ), 'staff', { req: true, wide: true, f: 'expense' })}
          </div>
        </fieldset>

        <fieldset>
          <legend><b className="step">3</b> โครงการ / กิจกรรม <small className="muted">(ระบบเติมให้)</small></legend>
          <div className="form-grid">
            {field('โครงการ', <div className="auto-v">{d.projectName}</div>, 'auto', { wide: true, f: 'projectName' })}
            {d.mainActivityName && field('กิจกรรม', <div className="auto-v">{d.mainActivityName}</div>, 'auto', { wide: true })}
            {field('กิจกรรมย่อย', <div className="auto-v">{d.subActivityName}</div>, 'auto', { wide: true })}
            {field('แหล่งงบประมาณ', <div className="auto-v">{d.fund || '–'}</div>, 'auto')}
            {ctx.codesSaved
              ? (
                <>
                  {field('รหัสงบประมาณ (20 หลัก)', <div className="auto-v num">{d.budgetCode}</div>, 'auto', { f: 'budgetCode' })}
                  {field('รหัสกิจกรรมหลัก (17 หลัก)', <div className="auto-v num">{d.mainActivityCode}</div>, 'auto', { f: 'mainActivityCode', hint: ctx.codesRef === 'บันทึกไว้กับกิจกรรม' ? 'บันทึกไว้กับกิจกรรมแล้ว' : `ดึงจากฐานข้อมูลรหัสงบประมาณ · ${ctx.codesRef}` })}
                </>
              )
              : (
                <>
                  {field('รหัสงบประมาณ (20 หลัก) — ไม่พบในฐานข้อมูล', <input value={d.budgetCode} onChange={(ev) => set('budgetCode', ev.target.value.replace(/\D/g, '').slice(0, 20))} inputMode="numeric" placeholder="07011152034002000000" />, 'staff', { f: 'budgetCode', hint: `${d.budgetCode.length}/20 หลัก · กรอกครั้งแรกครั้งเดียว ระบบจำไว้` })}
                  {field('รหัสกิจกรรมหลัก (17 หลัก)', <input value={d.mainActivityCode} onChange={(ev) => set('mainActivityCode', ev.target.value.replace(/\D/g, '').slice(0, 17))} inputMode="numeric" placeholder="07011690009900000" />, 'staff', { f: 'mainActivityCode', hint: `${d.mainActivityCode.length}/17 หลัก` })}
                </>
              )}
          </div>
        </fieldset>

        <fieldset>
          <legend><b className="step">4</b> ยอดเงิน <small className="muted">(เชื่อมกับงบของกิจกรรม)</small></legend>
          <div className="money-grid">
            {field('ยอดเงินงบประมาณ', <div className="auto-v num">{formatMoneyPlain(d.budgetSatang)} บาท <small>({bahtText(d.budgetSatang)})</small></div>, 'auto')}
            {field('ขอเบิก/ยืมมาแล้ว', <div className="auto-v num">{d.previousSatang ? <>{formatMoneyPlain(d.previousSatang)} บาท <small>({bahtText(d.previousSatang)})</small></> : '-  บาท'}</div>, 'auto')}
            {field(`${verb}ครั้งนี้ (บาท)`, (
              <input className="big num" inputMode="decimal" value={amt} onChange={(ev) => setAmt(ev.target.value)} placeholder="เช่น 4,000" required readOnly={lockedMoney} aria-describedby={`${ids}-amt`} />
            ), 'staff', { req: true, f: 'request' })}
            {field('งบประมาณคงเหลือ', <div className={`auto-v num ${remaining < 0 ? 'neg' : ''}`}>{formatMoneyPlain(remaining)} บาท <small>({bahtText(remaining)})</small></div>, 'auto')}
          </div>
          <p id={`${ids}-amt`} className="hint" style={remaining < 0 || (unit && satang > unitLeft) ? { color: 'var(--clay)' } : undefined}>
            {satang > 0 && <>ตัวอักษร: {bahtText(satang)} · </>}
            {remaining < 0 ? 'เกินงบประมาณคงเหลือของกิจกรรม' : unit && satang > unitLeft ? `เกินงบคงเหลือของ${unitName(unitId)} (${formatMoneyPlain(unitLeft)} บาท) — ตรวจอีกครั้ง` : unit ? `${unitName(unitId)} คงเหลือ ${formatMoneyPlain(unitLeft)} บาท` : ''}
          </p>
        </fieldset>

        <fieldset className="memo-body-edit">
          <legend><b className="step">5</b> ข้อความเนื้อหา</legend>
          <div className="memo-actions" style={{ marginBottom: 'var(--s2)' }}>
            <div className="segmented" role="group" aria-label="การจัดข้อความ">
              <button type="button" aria-pressed={d.align === 'left'} onClick={() => set('align', 'left')}>ชิดซ้าย</button>
              <button type="button" aria-pressed={d.align === 'justify'} onClick={() => set('align', 'justify')}>ชิดขอบทั้งสองด้าน</button>
            </div>
            <label className="small" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" checked={d.thaiNumerals} onChange={(ev) => set('thaiNumerals', ev.target.checked)} style={{ width: 20, minHeight: 20 }} /> ใช้เลขไทย (ตามแบบหนังสือราชการ)
            </label>
          </div>
          {editBody ? (
            <>
              <textarea value={bodyText} aria-label="ข้อความเนื้อหา (หนึ่งบรรทัด = หนึ่งย่อหน้า)"
                onChange={(ev) => set('bodyOverride', ev.target.value.split('\n'))} />
              <div className="memo-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { set('bodyOverride', undefined); setEditBody(false); }}>ใช้ข้อความอัตโนมัติ</button>
                <span className="hint">หนึ่งบรรทัด = หนึ่งย่อหน้า · บรรทัดแรกย่อหน้า 2.5 ซม. ให้เอง</span>
              </div>
              {stale && <p className="memo-warn" role="alert">ยอดเงินในข้อความไม่ตรงกับยอดล่าสุด — แก้ตัวเลขหรือกด "ใช้ข้อความอัตโนมัติ"</p>}
            </>
          ) : (
            <div className="memo-actions">
              <span className="hint">ระบบเขียนข้อความจากข้อมูลด้านบนให้ (ดูตัวอย่างหน้าเอกสาร)</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { set('bodyOverride', memoParagraphs(data)); setEditBody(true); }}>แก้ไขข้อความเอง</button>
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend><b className="step">6</b> ผลการตรวจสอบ</legend>
          <div className="memo-checks" id="mf-checks">
            <label><input type="checkbox" checked={d.checks.ok} onChange={() => toggle('ok')} /> ถูกต้องตามคู่มือโครงการ</label>
            <label><input type="checkbox" checked={d.checks.returnFix} onChange={() => toggle('returnFix')} /> ส่งคืนแก้ไข</label>
            {d.checks.returnFix && field('เนื่องจาก', <input value={d.checks.returnReason} onChange={(ev) => setD((c) => ({ ...c, checks: { ...c.checks, returnReason: ev.target.value } }))} required />, 'staff', { req: true })}
            <label><input type="checkbox" checked={d.checks.forward} onChange={() => toggle('forward')} /> ส่งฝ่ายบริหารทั่วไปเพื่อดำเนินการต่อไป</label>
          </div>
        </fieldset>

        <fieldset>
          <legend><b className="step">7</b> ผู้ลงนาม</legend>
          <div className="form-grid">
            {field('ผู้ตรวจสอบ (ข้อมูลของฉัน)', <div className="auto-v">{d.signer.name || '–'}<small>{d.signer.position}</small></div>, 'auto', { f: 'signer', hint: existing ? 'คงผู้จัดทำเดิม' : undefined })}
            {field('หัวหน้ากลุ่ม / ผู้รักษาการ', <input value={d.head.name} onChange={(ev) => setHead('name', ev.target.value)} placeholder="ชื่อพร้อมคำนำหน้า" />, 'auto', { f: 'head' })}
            {field('ตำแหน่ง', <input value={d.head.position} onChange={(ev) => setHead('position', ev.target.value)} />, 'auto')}
            {field('บรรทัดที่สอง', <input value={d.head.line2 ?? ''} onChange={(ev) => setHead('line2', ev.target.value)} placeholder="เช่น รักษาการหัวหน้ากลุ่มอารักขาพืช" />, 'auto')}
          </div>
          <div className="head-save">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !d.head.name.trim()} onClick={saveHead}>บันทึกเป็นค่าประจำกลุ่ม</button>
            <span className="xs muted">ระบบจำหัวหน้ากลุ่ม/ผู้รักษาการล่าสุดให้อัตโนมัติเมื่อบันทึกเอกสาร และใช้เป็นค่าเริ่มต้นในฉบับถัดไป</span>
          </div>
        </fieldset>

      </aside>

      <section className="ws-view" aria-label="ตัวอย่างหน้าเอกสาร">
        <DocViewer
          label="ตัวอย่างบันทึกข้อความ (A4)"
          left={(
            <button type="button" className="dv-btn dv-hide-sm" onClick={() => setHideForm((h) => !h)} aria-pressed={hideForm}>{hideForm ? 'แสดงฟอร์ม' : 'ซ่อนฟอร์ม'}</button>
          )}
          right={(
            <>
              <label className="dv-check"><input type="checkbox" checked={guide} onChange={(ev) => setGuide(ev.target.checked)} /> แสดงช่องกรอก</label>
              <button type="button" className="dv-btn dv-primary" onClick={() => printMemo(data)}>พิมพ์</button>
            </>
          )}
        >
          <MemoDocument d={data} onToggle={toggle} guide={guide ? { onField: goField } : null} />
        </DocViewer>
      </section>

      <footer className="ws-actions">
        {error && <ErrorBox error={error} />}
        <div className="ws-actions-row">
          <button type="button" className="btn btn-lg" onClick={review} disabled={busy}>ตรวจทานและบันทึก</button>
          <span className="ws-sum num" aria-live="polite">{satang > 0 ? <>ขอเบิก <b>{formatMoneyPlain(satang)}</b> · คงเหลือ <b className={remaining < 0 ? 'neg' : ''}>{formatMoneyPlain(remaining)}</b> บาท</> : 'กรอกยอดขอเบิกครั้งนี้'}</span>
        </div>
      </footer>
      </div>

      <Sheet open={confirm} title="ยืนยันบันทึกข้อความ" onClose={() => setConfirm(false)}>
        <dl className="confirm-dl">
          <dt>ที่</dt><dd>{memoDocNo(data)}</dd>
          <dt>วันที่</dt><dd>{formatThaiDateLong(data.date)}</dd>
          <dt>ประเภท</dt><dd>{MEMO_KIND_LABEL[kind]}เงินราชการ</dd>
          <dt>{verb}ครั้งนี้</dt><dd className="num"><b>{formatMoneyPlain(satang)}</b> บาท ({bahtText(satang)})</dd>
          {amountChanged && <><dt>ยอดเดิม</dt><dd className="num">{formatMoneyPlain(existing!.amountSatang)} บาท</dd></>}
          <dt>คงเหลือหลังครั้งนี้</dt><dd className="num">{formatMoneyPlain(remaining)} บาท</dd>
          <dt>ผลการตรวจสอบ</dt><dd>{[data.checks.ok && 'ถูกต้องตามคู่มือ', data.checks.returnFix && `ส่งคืนแก้ไข (${data.checks.returnReason})`, data.checks.forward && 'ส่งฝ่ายบริหารทั่วไป'].filter(Boolean).join(' · ') || 'ยังไม่ได้เลือก'}</dd>
        </dl>
        <p className="small">เมื่อกด <b>ยืนยันและบันทึก</b> ระบบจะนับเป็นเบิกจ่ายแล้วทันที วันที่ {formatThaiDate(data.date)} และเก็บ Google Doc + PDF ไว้ใน Google Drive ของโครงการ</p>
        {existing && (amountChanged || existing.date !== data.date || existing.docNo !== memoDocNo(data)) && (
          <label className="field"><span className={amountChanged ? 'req' : ''}>เหตุผลการแก้ไข{amountChanged ? ' (จำเป็นเมื่อแก้ยอดเงิน)' : ''}</span><input value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="เช่น แก้ยอดตามใบเสร็จจริง, แก้เลขที่หนังสือผิด" /></label>
        )}
        {error && <ErrorBox error={error} />}
        <div className="row-gap">
          <button type="button" className="btn btn-lg" onClick={save} disabled={busy || (amountChanged && reason.trim().length < 3)}>{busy ? 'กำลังบันทึกและสร้างไฟล์…' : 'ยืนยันและบันทึก'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirm(false)}>กลับไปแก้ไข</button>
        </div>
      </Sheet>
    </div>
  );
}

/** หลังบันทึก: ลิงก์ไฟล์ใน Drive + พิมพ์ */
export function MemoSaved({ m, onNew, onEdit }: { m: MemoRecord; onNew: () => void; onEdit: () => void }) {
  const toast = useToast();
  const { busy, error, run } = useSubmit();
  const [rec, setRec] = useState(m);
  return (
    <div className="memo-ok-card" role="status">
      <h3>บันทึกแล้ว — ที่ {rec.docNo} ลงวันที่ {formatThaiDateLong(rec.date)}</h3>
      <p className="small">นับเป็นเบิกจ่ายแล้ว {formatMoneyPlain(rec.amountSatang)} บาท · ฉบับที่ {rec.revision}</p>
      {error && <ErrorBox error={error} />}
      <div className="memo-actions">
        {rec.pdfUrl && <a className="btn" href={rec.pdfUrl} target="_blank" rel="noopener noreferrer">เปิด PDF</a>}
        {rec.docUrl && <a className="btn btn-ghost" href={rec.docUrl} target="_blank" rel="noopener noreferrer">เปิด Google Doc (แก้ไขได้)</a>}
        <button type="button" className="btn btn-ghost" onClick={() => printMemo(rec.data)}>พิมพ์</button>
        <button type="button" className="btn btn-ghost" onClick={onEdit}>แก้ไขบันทึกนี้</button>
        <button type="button" className="btn btn-ghost" onClick={onNew}>จัดทำบันทึกฉบับใหม่</button>
      </div>
      {rec.renderStatus === 'ERROR' && (
        <p className="memo-warn">สร้างไฟล์ใน Drive ไม่สำเร็จ ({rec.renderError}) — การเบิกจ่ายบันทึกแล้ว
          {' '}<button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => { const r = await call('memos.render', { id: rec.id }); setRec(r); if (r.renderStatus === 'OK') toast('สร้างไฟล์แล้ว'); })}>สร้างไฟล์อีกครั้ง</button>
        </p>
      )}
      {!rec.docUrl && rec.renderStatus === 'OK' && <p className="hint">โหมดสาธิต: ไม่ได้สร้างไฟล์จริงใน Google Drive</p>}
    </div>
  );
}
