import React,{useCallback,useEffect,useState} from 'react';
import {RefreshCw,ShieldCheck,Smartphone,CheckCircle2,XCircle,KeyRound,Copy,Plus,RotateCcw} from 'lucide-react';
import {formatPHDateTime,formatPHP} from '../../utils/formatters';
import { ExportDataButton } from '../common/ExportDataButton';

type PaymentRow={id:number;provider:string;provider_transaction_id:string|null;sender_name:string|null;sender_mobile_masked:string|null;amount:string;payment_message:string;transaction_at:string|null;captured_at:string;verification_status:string;device_name:string;verification_note:string|null};
type BridgeDevice={id:number;device_name:string;status:string;created_at:string;last_seen_at:string|null;revoked_at:string|null};
type IssuedCredential={device:BridgeDevice;device_password:string;warning:string};

function generateDevicePassword(){
 const bytes=new Uint8Array(32); window.crypto.getRandomValues(bytes);
 let binary=''; bytes.forEach(value=>binary+=String.fromCharCode(value));
 return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

export const PaymentBridgeView:React.FC<{mode?:'notifications'|'admin'}>=({mode='notifications'})=>{
 const [rows,setRows]=useState<PaymentRow[]>([]),[devices,setDevices]=useState<BridgeDevice[]>([]);
 const [status,setStatus]=useState('Pending Verification'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState<Record<number,string>>({});
 const [deviceName,setDeviceName]=useState('Samsung Note 20 – Owner Payment Gateway'),[devicePassword,setDevicePassword]=useState(''),[issued,setIssued]=useState<IssuedCredential|null>(null);
 const [isAdmin,setIsAdmin]=useState(false);
 const load=useCallback(async()=>{
  setBusy(true);setError('');
  try{
   if(mode==='notifications'||mode==='admin'){const r=await fetch(`/api/payment-bridge/notifications?status=${encodeURIComponent(status)}`,{credentials:'same-origin',cache:'no-store'});const d=await r.json();if(!r.ok)throw Error(d.error||'Unable to load payment notifications');setRows(d.rows||[]);}
   const me=await fetch('/api/me',{credentials:'same-origin',cache:'no-store'});
   if(me.ok){const user=(await me.json()).user;const admin=['Admin','Super Admin'].includes(user?.role);setIsAdmin(admin);if(admin && mode==='admin'){const dr=await fetch('/api/payment-bridge/devices',{credentials:'same-origin',cache:'no-store'});if(dr.ok)setDevices((await dr.json()).rows||[]);}}
  }catch(e:any){setError(e.message)}finally{setBusy(false)}
 },[status,mode]);
 useEffect(()=>{void load();const t=window.setInterval(()=>void load(),10000);return()=>window.clearInterval(t)},[load]);
 const registerDevice=async()=>{
  setError('');
  if(!deviceName.trim()){setError('Enter a name for the Samsung device.');return;}
  if(devicePassword.length<32){setError('Generate or enter a device password of at least 32 characters.');return;}
  setBusy(true);
  try{
   const r=await fetch('/api/payment-bridge/devices',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({device_name:deviceName.trim(),device_password:devicePassword})});
   const d=await r.json();if(!r.ok)throw Error(d.error||'Unable to register device');
   setIssued(d);setDevicePassword('');
   const dr=await fetch('/api/payment-bridge/devices',{credentials:'same-origin',cache:'no-store'});if(dr.ok)setDevices((await dr.json()).rows||[]);
  }catch(e:any){setError(e.message)}finally{setBusy(false)}
 };
 const revokeDevice=async(id:number)=>{
  if(!window.confirm('Revoke this Samsung device? It will no longer be able to forward notifications.'))return;
  setBusy(true);try{const r=await fetch(`/api/payment-bridge/devices/${id}/revoke`,{method:'POST',credentials:'same-origin'});const d=await r.json();if(!r.ok)throw Error(d.error||'Unable to revoke device');await load()}catch(e:any){setError(e.message)}finally{setBusy(false)}
 };
 const review=async(id:number,action:'confirm'|'reject')=>{
  if(action==='reject'&&!note[id]?.trim()&&!window.confirm('Reject this payment notification without a note?'))return;
  if(action==='confirm'&&!window.confirm('Confirm this payment? This will create a completed Deposit Transaction.'))return;
  setBusy(true);try{const r=await fetch(`/api/payment-bridge/notifications/${id}/${action}`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({note:note[id]||''})});const d=await r.json();if(!r.ok)throw Error(d.error||'Unable to review payment');await load()}catch(e:any){setError(e.message)}finally{setBusy(false)}
 };
 return <div className="space-y-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">{mode==='admin'?'Payment Device Administration':'Payment Notification Center'}</h2><p className="text-xs text-neutral-500">{mode==='admin'?'Register, monitor and revoke authorized Android notification devices.':'Review incoming GCash and Maya payment notifications matching the required mfp payment-note prefix.'}</p></div><button onClick={()=>void load()} disabled={busy} className="inline-flex items-center gap-2 rounded border bg-white px-3 py-2 text-xs"><RefreshCw size={14}/> Refresh</button></div>
  {mode==='admin'&&<div className="grid gap-3 sm:grid-cols-3"><div className="rounded-lg border bg-white p-3"><div className="flex items-center gap-2 text-xs text-neutral-500"><Smartphone size={15}/> Notification source</div><div className="mt-1 text-sm font-semibold">Samsung Android phone</div><div className="text-xs text-neutral-500">Private NetBird connection</div></div><div className="rounded-lg border bg-white p-3"><div className="flex items-center gap-2 text-xs text-neutral-500"><ShieldCheck size={15}/> Message filter</div><div className="mt-1 text-sm font-semibold">mfp*</div><div className="text-xs text-neutral-500">Case-insensitive prefix</div></div><div className="rounded-lg border bg-white p-3"><div className="text-xs text-neutral-500">Displayed records</div><div className="mt-1 text-2xl font-semibold">{rows.length}</div><div className="text-xs text-neutral-500">Maximum 500 per query</div></div></div>}
  {mode==='admin'&&!isAdmin&&<div className="rounded-lg border bg-white p-6 text-sm text-neutral-600">You do not have permission to manage payment devices.</div>}
  {mode==='admin'&&isAdmin&&<section className="rounded-lg border bg-white p-4 space-y-3">
   <div className="flex items-center gap-2"><KeyRound size={16}/><h3 className="font-semibold text-sm">Samsung device registration</h3></div>
   <p className="text-xs text-neutral-500">Create a separate password for the phone. This is not your CRM login, CRM session cookie, or JWT secret. The CRM stores only a SHA-256 hash of this password.</p>
   <div className="grid gap-2 sm:grid-cols-2"><label className="text-xs space-y-1"><span className="font-medium">Device name</span><input value={deviceName} onChange={e=>setDeviceName(e.target.value)} className="w-full rounded border px-3 py-2" maxLength={120}/></label><label className="text-xs space-y-1"><span className="font-medium">Device password (minimum 32 characters)</span><input value={devicePassword} onChange={e=>setDevicePassword(e.target.value)} className="w-full rounded border px-3 py-2 font-mono" autoComplete="new-password"/></label></div>
   <div className="flex flex-wrap gap-2"><button onClick={()=>setDevicePassword(generateDevicePassword())} type="button" className="inline-flex items-center gap-1.5 rounded border px-3 py-2 text-xs"><RotateCcw size={13}/> Generate secure password</button><button onClick={()=>void registerDevice()} disabled={busy||devicePassword.length<32} className="inline-flex items-center gap-1.5 rounded bg-neutral-900 px-3 py-2 text-xs text-white disabled:opacity-40"><Plus size={14}/> Register device</button></div>
   {issued&&<div className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-2"><div className="font-semibold">Device registered. Copy these credentials now; the password cannot be recovered later.</div><div>Device ID: <strong className="font-mono">{issued.device.id}</strong></div><div className="break-all rounded bg-white p-2 font-mono select-all">{issued.device_password}</div><button type="button" onClick={()=>void navigator.clipboard.writeText(`Device ID: ${issued.device.id}\nDevice password: ${issued.device_password}`)} className="inline-flex items-center gap-1 rounded border border-emerald-500 px-2 py-1"><Copy size={12}/> Copy setup credentials</button><p>Store it only in the Payment Bridge app on the Samsung phone. Do not paste it into chat, screenshots, or source control.</p></div>}
   {devices.length>0&&<div className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-semibold">Registered devices</h4><ExportDataButton tableKey="payment_bridge_admin" tableLabel="Payment Bridge Devices" rows={devices as unknown as Record<string, unknown>[]}/></div>{devices.map(d=><div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-xs"><div><strong>{d.device_name}</strong> <span className="text-neutral-500">#{d.id} · {d.status}</span><div className="text-[11px] text-neutral-500">Last contact: {d.last_seen_at?formatPHDateTime(d.last_seen_at):'Not connected yet'}</div></div>{d.status==='Active'&&<button onClick={()=>void revokeDevice(d.id)} disabled={busy} className="rounded border border-red-300 px-2 py-1 text-red-700">Revoke</button>}</div>)}</div>}
  </section>}
  {error&&<div className="rounded border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
  {mode==='notifications'&&<><div className="flex flex-wrap items-center justify-between gap-2"><ExportDataButton tableKey="payment_bridge" tableLabel="Payment Notifications" rows={rows as unknown as Record<string, unknown>[]}/><div className="flex flex-wrap items-center gap-2"><label className="text-xs font-medium">Status</label><select value={status} onChange={e=>setStatus(e.target.value)} className="rounded border bg-white px-3 py-2 text-xs"><option>Pending Verification</option><option>Confirmed</option><option>Rejected</option></select></div></div>
  <div className="space-y-3">{rows.map(r=><div key={r.id} className="rounded-lg border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><div className="text-sm font-semibold">{r.provider} · {formatPHP(Number(r.amount))}</div><div className="mt-1 text-xs text-neutral-500">Reference: {r.provider_transaction_id||'Not supplied'} · Sender: {r.sender_name||'Not supplied'} {r.sender_mobile_masked?`(${r.sender_mobile_masked})`:''}</div></div><span className={`rounded-full px-2 py-1 text-[11px] ${r.verification_status==='Pending Verification'?'bg-amber-100 text-amber-800':r.verification_status==='Confirmed'?'bg-green-100 text-green-800':'bg-red-100 text-red-800'}`}>{r.verification_status}</span></div><div className="mt-3 rounded bg-neutral-50 p-3 text-xs"><div className="font-semibold text-neutral-500">Payment message</div><div className="mt-1 break-words">{r.payment_message}</div></div><div className="mt-2 text-[11px] text-neutral-500">Transaction: {r.transaction_at?formatPHDateTime(r.transaction_at):'Not provided'} · Captured: {formatPHDateTime(r.captured_at)} · Device: {r.device_name}</div>{r.verification_status==='Pending Verification'&&<><textarea value={note[r.id]||''} onChange={e=>setNote({...note,[r.id]:e.target.value})} placeholder="Optional verification note" className="mt-3 w-full rounded border p-2 text-xs"/><div className="mt-2 flex flex-wrap gap-2"><button disabled={busy} onClick={()=>void review(r.id,'confirm')} className="inline-flex items-center gap-1 rounded bg-green-700 px-3 py-2 text-xs text-white"><CheckCircle2 size={14}/> Confirm payment</button><button disabled={busy} onClick={()=>void review(r.id,'reject')} className="inline-flex items-center gap-1 rounded border border-red-200 px-3 py-2 text-xs text-red-700"><XCircle size={14}/> Reject</button></div></>}</div>)}{!rows.length&&!busy&&<div className="rounded-lg border bg-white p-8 text-center text-xs text-neutral-500">No payment notifications found for this status.</div>}</div>
  <p className="text-[11px] text-neutral-500">Confirming a notification creates a completed record in Deposit Transactions. A notification alone never increases petty cash. Notifications stay pending until an authorized user manually confirms them.</p></>}
 </div>;
};
