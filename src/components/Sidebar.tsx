import React, { useEffect, useRef, useState } from 'react';
import * as LucideIcons from 'lucide-react';
import {
  LayoutDashboard, BarChart3, Workflow, Target, ShoppingCart, PhoneCall,
  FileSpreadsheet, Truck, Wallet, Compass, Users, Fish, Shield, History,
  Sliders, PanelLeftClose, PanelLeftOpen, ChevronRight, Building2, UserRound, X,
} from 'lucide-react';
import { useCRM } from '../context/CRMContext';
import { TabKey } from './Navbar';

interface Props {
  activeTab: TabKey;
  workspace: 'crm'|'expenses';
  setWorkspace: (workspace:'crm'|'expenses')=>void;
  setActiveTab: (tab: TabKey) => void;
  isCollapsed: boolean;
  setIsCollapsed: (collapsed: boolean) => void;
  onOpenBranding: () => void;
  onOpenDeployment: () => void;
  onOpenAbout: () => void;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
}

export const Sidebar: React.FC<Props> = ({
  activeTab, setActiveTab, isCollapsed, setIsCollapsed,
  onOpenAbout, mobileOpen, setMobileOpen,
}) => {
  const { branding, currentUser, opportunities, orders, followUpOrders, deliveries, rolePermissions } = useCRM();
  const isAdmin = ['Admin','Super Admin'].includes(currentUser?.role || '');
  const isSuperAdmin = currentUser?.role === 'Super Admin';
  const items: {key:TabKey;label:string;group:string;subGroup?:string;icon:React.ReactNode;badge?:number;adminOnly?:boolean}[] = [
    {key:'dashboard',label:'Overview',group:'Management',icon:<LayoutDashboard/>},
    {key:'business_intelligence',label:'Business Intelligence',group:'Management',icon:<BarChart3/>},
    {key:'catalog',label:'Catalog & Pricing',group:'Management',icon:<Fish/>},
    {key:'opportunities',label:'Opportunities',group:'Sales',icon:<Target/>,badge:opportunities.length},
    {key:'orders',label:'Orders',group:'Sales',icon:<ShoppingCart/>,badge:orders.filter(o=>!['order complete','cancelled'].includes((o.status||'Pending').trim().toLowerCase())).length},
    {key:'follow_up_orders',label:'Follow-ups',group:'Sales',icon:<PhoneCall/>,badge:followUpOrders.filter(f=>f.status==='Scheduled').length},
    {key:'payment_bridge',label:'Payment Notification Center',group:'Sales',icon:<Shield/>},
    {key:'invoices',label:'Invoices',group:'Operations',icon:<FileSpreadsheet/>},
    {key:'deliveries',label:'Deliveries',group:'Operations',icon:<Truck/>,badge:deliveries.filter(d=>d.status==='Pending'||d.status==='Out for Delivery').length},
    {key:'revenues',label:'Revenues',group:'Operations',icon:<Wallet/>},
    {key:'farm_registries',label:'Farm Registries',group:'People',subGroup:'Customer Records',icon:<Compass/>},
    {key:'contact_people',label:'Contact People',group:'People',subGroup:'Customer Records',icon:<Users/>},
    {key:'employees',label:'Employees',group:'People',subGroup:'Company Employees',icon:<UserRound/>},
    {key:'attendance',label:'Attendance',group:'People',subGroup:'Company Employees',icon:<FileSpreadsheet/>},
    {key:'weekly_attendance',label:'Weekly Attendance',group:'Payroll',icon:<FileSpreadsheet/>},
    {key:'salaries',label:'Salaries',group:'Payroll',icon:<Wallet/>},
    {key:'agents',label:'Agents & Access Control',group:'Administration',icon:<Shield/>},
    {key:'histories',label:'Histories (Audit)',group:'Administration',icon:<History/>},
    {key:'automation',label:'Automation & Workflows',group:'Administration',icon:<Workflow/>},
    {key:'status_tables',label:'Status & Lookups',group:'Administration',icon:<Sliders/>},
    {key:'payment_bridge_admin',label:'Payment Device Administration',group:'Administration',icon:<Shield/>,adminOnly:true},
    {key:'discount_code_admin',label:'Generate Discount Code',group:'Administration',icon:<Sliders/>},
    {key:'discount_audit',label:'Discount Audit',group:'Administration',icon:<History/>},
    {key:'expenses_overview',label:'Expense Overview',group:'Expenses Reports',icon:<LayoutDashboard/>},
    {key:'disbursements',label:'Disbursements',group:'Expenses Reports',icon:<Wallet/>},
    {key:'purchases',label:'Purchases',group:'Expenses Reports',icon:<ShoppingCart/>},
    {key:'extra_expenses',label:'Extra Expenses',group:'Expenses Reports',icon:<FileSpreadsheet/>},
    {key:'deposit_transactions',label:'Deposit Transactions',group:'Expenses Reports',icon:<Wallet/>},
    {key:'petty_cash',label:'Petty Cash',group:'Expenses Reports',icon:<Wallet/>},
  ];
  const allowed = isSuperAdmin ? items.map(i=>i.key) : (rolePermissions[currentUser?.role||'']||['dashboard']);
  const roleCaps=rolePermissions[currentUser?.role||'']||[];
  const visible = items.filter(i=>(allowed.includes(i.key) || (i.key==='discount_code_admin' && roleCaps.includes('discount:generate')) || (i.key==='discount_audit' && roleCaps.includes('discount:view-audit'))) && (!i.adminOnly || isAdmin) && (i.key!=='discount_code_admin' || isSuperAdmin || roleCaps.includes('discount:generate')) && (i.key!=='discount_audit' || isSuperAdmin || isAdmin || roleCaps.includes('discount:view-audit')));
  const groups = [...new Set(visible.map(i=>i.group))];
  const activeGroup = visible.find(i=>i.key===activeTab)?.group || 'Management';
  const [openGroup,setOpenGroup] = useState<string|null>(null);
  const menuRootRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!openGroup) return;
    const onPointerDown=(event:PointerEvent)=>{
      if(menuRootRef.current && !menuRootRef.current.contains(event.target as Node)) setOpenGroup(null);
    };
    const onKeyDown=(event:KeyboardEvent)=>{ if(event.key==='Escape') setOpenGroup(null); };
    document.addEventListener('pointerdown',onPointerDown);
    document.addEventListener('keydown',onKeyDown);
    return ()=>{document.removeEventListener('pointerdown',onPointerDown);document.removeEventListener('keydown',onKeyDown);};
  },[openGroup]);
  const defaults:Record<string,string> = {
    dashboard:'LayoutDashboard',business_intelligence:'BarChart3',catalog:'Fish',opportunities:'Target',orders:'ShoppingCart',
    follow_up_orders:'PhoneCall',payment_bridge:'Shield',invoices:'FileSpreadsheet',deliveries:'Truck',revenues:'Wallet',
    farm_registries:'Compass',contact_people:'Users',employees:'Users',attendance:'FileSpreadsheet',weekly_attendance:'FileSpreadsheet',
    salaries:'Wallet',agents:'Shield',histories:'History',automation:'Workflow',status_tables:'Sliders',payment_bridge_admin:'Shield',discount_code_admin:'Sliders',discount_audit:'History',
    expenses_overview:'LayoutDashboard',disbursements:'Wallet',purchases:'ShoppingCart',extra_expenses:'FileSpreadsheet',
    deposit_transactions:'Wallet',petty_cash:'Wallet',
  };
  const initial=(branding.company_name||'M').charAt(0).toUpperCase();
  const renderIcon=(key:string,fallback:React.ReactNode)=>{
    const cfg=branding.table_icon_config?.[key];
    const name=cfg?.icon && !['DollarSign','PhilippinePeso'].includes(cfg.icon) ? cfg.icon : defaults[key];
    const Icon=(LucideIcons as any)[name];
    return <span className="nav-table-icon inline-flex h-5 w-5 shrink-0 items-center justify-center" style={cfg?.color?{color:cfg.color}:undefined}>{key==='revenues'||key==='salaries'||key==='disbursements'?<span className="font-semibold">₱</span>:Icon?<Icon className="h-4 w-4"/>:fallback}</span>;
  };
  return <>
    {mobileOpen&&<div onClick={()=>setMobileOpen(false)} className="fixed inset-0 z-40 bg-black/50 md:hidden"/>}
    <aside className={`fixed md:sticky top-0 left-0 z-40 flex h-screen flex-col border-r border-neutral-200 bg-white transition-all duration-200 ${mobileOpen?'w-64':isCollapsed?'w-[4.5rem]':'w-64'} ${mobileOpen?'translate-x-0':'-translate-x-full md:translate-x-0'}`}>
      <div className="flex h-16 items-center justify-between border-b border-neutral-200 px-4">
        <div className={`flex min-w-0 items-center gap-3 ${isCollapsed?'justify-center w-full':''}`}>
          <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded text-sm font-bold text-neutral-700">{branding.company_logo?<img src={branding.company_logo} alt={branding.company_name} className="h-full w-full object-contain"/>:<span>{initial}</span>}</div>
          {!isCollapsed&&<div className="min-w-0"><div className="truncate text-sm font-bold">{branding.company_name||'Farm Operations'}</div><button onClick={onOpenAbout} className="text-[10px] font-semibold text-blue-700 hover:underline">About · v2.12.3</button></div>}
        </div>
        {!isCollapsed&&<button onClick={()=>setIsCollapsed(true)} className="hidden rounded p-1.5 text-neutral-400 hover:bg-neutral-100 md:flex" title="Collapse sidebar"><PanelLeftClose className="h-4 w-4"/></button>}
        {isCollapsed&&<button onClick={()=>setIsCollapsed(false)} className="hidden rounded p-1.5 text-neutral-500 hover:bg-neutral-100 md:flex" title="Expand sidebar"><PanelLeftOpen className="h-4 w-4"/></button>}
      </div>
      <div ref={menuRootRef} className="relative flex min-h-0 flex-1 flex-col">
      <nav className="no-scrollbar flex-1 space-y-1 overflow-y-auto p-2">
        {groups.map(group=>{
          const selected=openGroup===group;
          const groupIcon:Record<string,React.ReactNode>={Management:<Building2/>,Sales:<Target/>,Operations:<Truck/>,People:<Users/>,Payroll:<Wallet/>,Administration:<Sliders/>, 'Expenses Reports':<FileSpreadsheet/>};
          return <button key={group} type="button" onClick={()=>setOpenGroup(prev=>prev===group?null:group)} aria-haspopup="menu" aria-expanded={selected} className={`group flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-xs font-semibold transition ${activeGroup===group?'bg-neutral-100 text-neutral-900':'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'} ${selected?'ring-1 ring-neutral-300':''}`}>
            <span className="nav-table-icon inline-flex h-5 w-5 shrink-0 items-center justify-center">{groupIcon[group]}</span>
            {(!isCollapsed||mobileOpen)&&<><span className="min-w-0 flex-1 truncate">{group}</span><ChevronRight className="h-4 w-4 text-neutral-400 transition-transform group-hover:translate-x-0.5"/></>}
            {isCollapsed&&!mobileOpen&&<span className="pointer-events-none absolute left-16 z-50 ml-2 whitespace-nowrap rounded bg-neutral-900 px-2 py-1 text-[11px] text-white opacity-0 shadow group-hover:opacity-100">{group}</span>}
          </button>;
        })}
      </nav>
      {openGroup&&<div role="menu" aria-label={`${openGroup} submenu`} className={`${mobileOpen?'fixed left-3 right-3 top-20 z-[100] w-auto':'absolute left-full top-2 z-[100] ml-2 w-[280px]'} overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(0,0,0,0.16)] dark:border-neutral-700 dark:bg-neutral-900`}>
        <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 dark:border-neutral-700">
          <div className="flex items-center gap-2 text-xs font-semibold text-neutral-900 dark:text-neutral-100"><span className="nav-table-icon">{{Management:<Building2/>,Sales:<Target/>,Operations:<Truck/>,People:<Users/>,Payroll:<Wallet/>,Administration:<Sliders/>, 'Expenses Reports':<FileSpreadsheet/>}[openGroup]}</span>{openGroup}</div>
          <button type="button" onClick={()=>setOpenGroup(null)} aria-label="Close submenu" className="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800"><X className="h-4 w-4"/></button>
        </div>
        <div className="max-h-[min(70vh,560px)] overflow-y-auto p-2">
          {(openGroup==='People' ? ['Customer Records','Company Employees'].flatMap(section=>[{section,items:visible.filter(i=>i.group===openGroup&&i.subGroup===section)}]) : [{section:'',items:visible.filter(i=>i.group===openGroup)}]).filter(({items})=>items.length>0).map(({section,items:sectionItems})=><React.Fragment key={section||openGroup}>{section&&<div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">{section}</div>}{sectionItems.map(item=>{
            const active=activeTab===item.key;
            return <button key={item.key} type="button" role="menuitem" onClick={()=>{setActiveTab(item.key);setOpenGroup(null);setMobileOpen(false);}} className={`group mt-0.5 flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-xs transition ${active?'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-white':'text-neutral-700 hover:bg-neutral-50 dark:text-neutral-200 dark:hover:bg-neutral-800'}`}>
              {renderIcon(item.key,item.icon)}<span className="min-w-0 flex-1">{item.label}</span>
              {!!item.badge&&item.badge>0&&<span className="rounded-full bg-neutral-200 px-2 py-0.5 font-mono text-[10px] text-neutral-700 dark:bg-neutral-700 dark:text-neutral-100">{item.badge}</span>}
            </button>;
          })}</React.Fragment>)}
        </div>
      </div>}
      </div>
    </aside>
  </>;
};
