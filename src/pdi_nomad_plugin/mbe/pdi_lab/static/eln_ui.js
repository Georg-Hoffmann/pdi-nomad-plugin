(function(){
'use strict';
const M=window.ELNModel, $=id=>document.getElementById(id);
const live=!!window.ELNNomad;
let d=M.blank(''), selected=null, view=false, dirty=false, busy=false;
const expanded=new Map([['holder',true],['bep',false],['growth_log',false],['qms',false],['layers',true]]);
let commentDrafts=[],activeHolder=null,savedEnvelope=null;
const pendingComments=()=>commentDrafts.some(c=>c.text.trim());
const el=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt!==undefined&&txt!==null)n.textContent=String(txt);if(cls)n.className=cls;return n};
const permitted=()=>!busy&&!view&&M.editable(d)&&!!activeHolder&&d.holder_ref===activeHolder.holder_ref;
const say=(msg,error=false)=>{$('status').textContent=msg;$('status').className=error?'danger':''};
function action(f,renderAll=true){try{d=f(d);dirty=true;say('Lokal bearbeitet · noch nicht nach NOMAD gespeichert');if(renderAll)render();else refreshStack();}catch(e){say(e.message,true);}}
function button(text,fn,disabled=false,cls=''){let b=el('button',text,cls);b.disabled=disabled;b.onclick=fn;return b;}
function field(label,value,onChange,type='text',opts=null){let wrapper=el('label',label,'field');let inp=el(opts?'select':type==='textarea'?'textarea':'input');if(opts){for(const [v,t] of opts){const o=el('option',t);o.value=v;inp.append(o);}}else if(type!=='textarea'){inp.type=type;if(type==='number')inp.step='any'}inp.value=value??'';inp.disabled=!permitted();inp.onchange=()=>{const v=type==='number'?(inp.value===''?null:Number(inp.value)):inp.value;if(typeof v==='number'&&!Number.isFinite(v)){say('Ungültige Zahl',true);return;}onChange(v);};wrapper.append(inp);return wrapper;}
function check(checked,fn,disabled=false){const i=el('input');i.type='checkbox';i.checked=!!checked;i.disabled=disabled||!permitted();i.onchange=()=>fn(i.checked);return i;}
function shortMaterial(value){
 const raw=String(value||'').trim(),formula=raw.replace(/\s+/g,'');
 const aliases={SrTiO3:'STO',GdScO3:'GSO',DyScO3:'DSO',NdGaO3:'NGO',LaAlO3:'LAO',
  MgO:'MgO',BaSnO3:'BSO',LaInO3:'LIO',Al2O3:'Al₂O₃'};
 if(Object.hasOwn(aliases,formula))return aliases[formula];
 const elements=[...new Set(formula.match(/[A-Z][a-z]?/g)||[])].sort().join(',');
 if(elements==='La,Lu,Nd,O,Sc')return 'NLLSO';
 return formula.length<=9?(formula||'Sample'):formula.slice(0,7)+'…';
}
function holderPanel(p){
 const dl=el('dl',null,'meta holder-meta');
 for(const [k,v] of [['Growth Run ID',d.growth_run_id],['Grower',d.grower],['Date',d.experiment_date_raw],['Holder',d.holder_label],['Experiment reference',d.experiment_ref?'present':'not resolved'],['Revision',d.revision],['State',d.state]])dl.append(el('dt',k),el('dd',v??'—'));
 p.append(dl);
 const layout=el('div',null,'holder-layout'),visual=el('div',null,'holder-visual'),g=el('div',null,'holder');
 for(const pos of ['','B','','E','A','C','','D','']){
  if(!pos){g.append(el('div'));continue;}
  const r=(d.positions||[]).find(x=>x.position===pos);
  const box=el('div',null,'pos'+(r?.usage==='substrate'?' filled':r?.usage?.endsWith('_dummy')?' dummy':''));
  box.append(el('b',pos));
  if(r){
   const label=r.usage==='substrate'?shortMaterial(r.substance):r.usage==='si_dummy'?'Si':r.usage==='sapphire_dummy'?'Al₂O₃':'—';
   box.append(el('span',label));
   box.title=[r.substrate_id,r.substance,r.usage].filter(Boolean).join(' · ');
  }
  g.append(box);
 }
 const imageUrl=window.ELNNomad?.imageUrl?.(d.holder_image);
 if(imageUrl){
  const photo=el('img',null,'holder-photo');photo.alt='Original holder image';photo.loading='lazy';
  photo.onerror=()=>{photo.hidden=true;};photo.src=imageUrl;
  visual.append(photo);
 }
 visual.append(g,el('p','Holder positions · schematic','subtle'));
 const wrap=el('div',null,'tablewrap'),t=el('table',null,'holder-table'),h=el('tr');
 for(const k of ['Position','Substrate ID','Material','Orientation','Size','Insert','Usage'])h.append(el('th',k));t.append(h);
 for(const pos of ['A','B','C','D','E']){
  const r=(d.positions||[]).find(x=>x.position===pos),row=el('tr');
  const fresh=activeHolder?.positions?.find(p=>p.position===pos&&p.substrate_ref===r?.substrate_ref);
  const orientation=r?.orientation??fresh?.orientation;
  for(const v of [pos,r?r.substrate_id||'—':'—',r?.substance,orientation,r?.size,r?.insert,r?.usage||'Unassigned'])row.append(el('td',v??'—'));
  t.append(row);
 }
 wrap.append(t);layout.append(visual,wrap);p.append(layout);
}
let preparationOpen=true;
const blankPreparation=()=>({recipe:null,rows:null,catalogPromise:null,selected:'',visibleFlows:0,params:{power_W:null,gas_flows:[{gas:null,controller:'MFC1',flow_sccm:null},{gas:null,controller:'MFC2',flow_sccm:null}],comment:''}});
let prepState=blankPreparation();
const pendingPreparation=()=>!!prepState.selected||!!prepState.recipe||Object.entries(prepState.params).some(([k,v])=>k==='gas_flows'?v.some(row=>row.gas!=null||row.flow_sccm!=null):v!=null&&v!=='');

const durationMinutes=seconds=>seconds==null?null:seconds/60;
function recipeAtmosphereText(n){
 if(n.atmosphere_conflict)return 'Conflicting atmosphere notes; see original text';
 const rows=n.gas_flows||[];
 return [n.atmosphere==='Vacuum'?'Vacuum':null,...rows.map(f=>[f.gas,f.flow_sccm==null?null:f.flow_sccm+' sccm',f.controller].filter(Boolean).join(' · '))].filter(Boolean).join('; ');
}
function visibleRecipeNote(raw,nominal,includePower=false){
 // Hide only metadata already decoded and displayed; keep all real comments and conflicting notes.
 return String(raw??'').split(/\r?\n/).filter(line=>{
  const parsed=M.recipeNominal({description:line});
  if(!nominal.atmosphere_conflict&&nominal.gas_flows!==null&&parsed.gas_flows!==null&&
     parsed.atmosphere===nominal.atmosphere&&JSON.stringify(parsed.gas_flows)===JSON.stringify(nominal.gas_flows))return false;
  if(includePower&&nominal.power_W!=null&&parsed.power_W===nominal.power_W)return false;
  return true;
 }).join('\n').trim();
}
function recipeView(container,recipe,nominal=M.recipeNominal(recipe.snapshot)){
 container.replaceChildren();
 if(nominal.steps.length){
  const table=el('table'),head=el('tr');
  for(const name of ['Step','Start (°C)','End (°C)','Duration (min)','Atmosphere / gas flow','RF power (W)','Comment'])head.append(el('th',name));
  table.append(head);
  nominal.steps.forEach((step,i)=>{
   const row=el('tr');
   for(const v of [step.name?String(i+1)+' · '+step.name:i+1,step.starting_temperature_C,step.ending_temperature_C,durationMinutes(step.duration_s),recipeAtmosphereText(step)||null,nominal.power_W,visibleRecipeNote(step.comment,step)||null])row.append(el('td',v??'—'));
   table.append(row);
  });container.append(table);
 }
 if(!nominal.steps.length&&nominal.power_W!=null){
  const table=el('table'),head=el('tr'),row=el('tr');
  head.append(el('th','RF power (W)'));row.append(el('td',nominal.power_W));
  table.append(head,row);container.append(table);
 }
 const gas=recipeAtmosphereText(nominal);
 if(gas&&(!nominal.steps.length||!nominal.steps.every(step=>recipeAtmosphereText(step)===gas)))container.append(el('p','Recipe atmosphere: '+gas));
 const description=visibleRecipeNote(nominal.description_raw,nominal,true);
 if(description)container.append(el('p',description,'recipe-preview'));
}
function preparationPanel(p){
 const section=el('details',null,'preparation-card');section.open=preparationOpen;
 section.ontoggle=()=>{preparationOpen=section.open;};
 section.append(el('summary','Surface treatment · Annealing'));
 const body=el('div',null,'accordion-body');
 let targets=[];
 try{targets=M.treatmentTargets(d);}catch(e){body.append(el('p',e.message,'subtle'));}
 if(targets.length){
  const summary=el('p','Positions: '+targets.map(t=>t.position).join(', ')+' · dummies excluded','subtle');
  summary.title=targets.map(t=>t.position+' · '+t.substrate_id).join('\n');body.append(summary);
 }
 if(permitted()&&targets.length&&window.ELNNomad?.listAnnealingRecipes){
  const state=prepState;
  const list=el('select'),o=el('option','Select GC / MC annealing recipe');o.value='';list.append(o);
  const info=el('p',state.recipe?'Location: '+state.recipe.chamber:'Loading recipes…','subtle');
  function populate(){
   list.replaceChildren(o);
   for(const r of state.rows||[]){
    const opt=el('option',r.chamber+' · '+r.label);opt.value=r.entry_id;list.append(opt);
   }
   list.value=state.selected;list.disabled=!state.rows?.length;
   if(!state.recipe)info.textContent=state.rows.length+' GC / MC recipes';
  }
  async function loadRecipes(){
   list.disabled=true;
   try{
    if(!state.rows){
     state.catalogPromise ||= window.ELNNomad.listAnnealingRecipes();
     state.rows=await state.catalogPromise;
    }
    if(state!==prepState)return;
    populate();
   }catch(e){if(state!==prepState)return;state.catalogPromise=null;info.textContent=e.message;retry.hidden=false;}
  }
  const retry=button('Retry recipes',()=>{retry.hidden=true;loadRecipes();});retry.hidden=true;
  const params=state.params;
  const additional=el('details');additional.open=true;
  additional.append(el('summary','Additional information (optional)'));
  const flowList=el('div',null,'surface-gas-flows');
  function renderFlows(){
   flowList.replaceChildren();
   for(const row of params.gas_flows){
    const gasFields=el('div',null,'fields surface-gas-row');
    gasFields.append(el('strong',row.controller),
     field('Gas',row.gas,v=>{row.gas=v||null;},'select',[['','—'],['O2','O₂'],['Ar','Ar'],['18O','¹⁸O']]),
     field('sccm',row.flow_sccm,v=>{row.flow_sccm=v;},'number'));
    flowList.append(gasFields);
   }
  }
  renderFlows();
  additional.append(flowList);
  additional.append(field('Comment',params.comment,v=>{params.comment=v;},'textarea'));
  const preview=el('div');
  const recipeDetails=el('details');recipeDetails.open=true;recipeDetails.hidden=!state.recipe;
  recipeDetails.append(el('summary','Recipe details · read-only'),preview);
  if(state.recipe)recipeView(preview,state.recipe);
  additional.hidden=!state.recipe;
  list.onchange=async()=>{
   state.recipe=null;state.selected=list.value;preview.replaceChildren();recipeDetails.hidden=true;additional.hidden=true;
   const id=list.value;if(!id)return;
   try{
    const r=await window.ELNNomad.readAnnealingRecipe(id);
    if(list.value!==id||state.selected!==id||state!==prepState)return;
    state.recipe=r;recipeView(preview,r);recipeDetails.hidden=false;additional.hidden=false;renderFlows();info.textContent='Location: '+r.chamber;
   }catch(e){info.textContent=e.message;}
  };
  body.append(list,info,retry,recipeDetails,additional,
   button('Clear',()=>{prepState=blankPreparation();render();}));
  loadRecipes();
 }
 for(const r of d.substrate_preparation||[]){
  const box=el('div',null,'card');
  box.append(el('b',r.recipe?.name||'Surface treatment'),el('p',r.timestamp?.utc||'—'),
   el('p',(r.targets||[]).map(t=>t.position+' · '+t.substrate_id).join(', ')),
   el('p',r.parameters?.comment||''),el('p',r.process_ref?'NOMAD process saved and verified':'ELN record · not saved as a native process yet','subtle'));
  if(r.recipe?.snapshot){
   const details=el('details'),content=el('div');
   details.append(el('summary',r.treatment_format_version>=2?'Recipe and additional information':'Recipe and historical values'),content);
   recipeView(content,r.recipe,r.recipe_parameters||M.recipeNominal(r.recipe.snapshot));
   for(const [key,label] of [['temperature_C','Actual T (°C)'],['duration_s','Actual duration (min)'],['power_W',r.treatment_format_version>=3?'Additional RF (W)':'Actual RF (W)']]){
    if(r.parameters?.[key]!=null)content.append(el('p',label+': '+(key==='duration_s'?durationMinutes(r.parameters[key]):r.parameters[key])));
   }
   if(!r.parameters?.gas_flows&&[r.parameters?.gas,r.parameters?.controller,r.parameters?.flow_sccm].some(v=>v!=null&&v!==''))content.append(el('p','Actual gas: '+[r.parameters?.gas,r.parameters?.controller,r.parameters?.flow_sccm==null?null:r.parameters.flow_sccm+' sccm'].filter(v=>v!=null&&v!=='').join(' · ')));
   for(const flow of r.parameters?.gas_flows||[])if(r.treatment_format_version>=2?(flow.gas!=null||flow.flow_sccm!=null):Object.values(flow).some(v=>v!=null&&v!==''))content.append(el('p',(r.treatment_format_version>=2?'Additional gas: ':'Actual gas: ')+[flow.gas,flow.controller,flow.flow_sccm==null?null:flow.flow_sccm+' sccm'].filter(v=>v!=null&&v!=='').join(' · ')));
   box.append(details);
  }
  body.append(box);
 }
 section.append(body);p.append(section);
}
let stackNode=null;
function refreshStack(){
 if(!stackNode)return;
 stackNode.replaceChildren();
 for(const [i,l] of (d.layers||[]).map((l,i)=>[i,l]).reverse()){
  const dopant=String(l.doping?.species_raw??'').trim();
  const composition=String(l.composition??'').trim()||'—';
  const displayComposition=dopant?dopant+':'+composition:composition;
  const box=button('Layer '+(i+1)+' · '+displayComposition,()=>{selected=l.id;render();},false,'stack-item layer-stack-button'+(selected===l.id?' active':''));
  const thickness=l.nominal_thickness_nm==null?'—':l.nominal_thickness_nm+' nm';
  const temperature=l.doping?.cell_temperature_C;
  const dopingLine=dopant?' · '+dopant+': '+(temperature==null?'—':temperature)+' °C':'';
  box.append(el('div',thickness+dopingLine,'stack-thickness'));
  const color=M.compositionColor(l.composition,dopant);
  if(color){
   box.style.backgroundColor='rgb('+color.join(',')+')';
   const linear=v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;};
   const light=color.map(linear).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   box.style.color=light>.179?'#111':'#fff';
  }
  box.style.width='100%';stackNode.append(box);
 }
 const materials=[...new Set((d.positions||[]).filter(p=>p.usage==='substrate').map(p=>shortMaterial(p.substance)).filter(Boolean))];
 const substrate=button('Substrate · '+(materials.join(', ')||'—'),()=>{selected=null;render()},false,'stack-item'+(selected===null?' active':''));
 substrate.style.width='100%';
 const treatments=(d.substrate_preparation||[]).map(r=>r.recipe?.name).filter(Boolean);
 if(treatments.length)substrate.append(el('div','Surface treatment: '+treatments.join(' · '),'subtle'));
 stackNode.append(substrate);
 const symbols=[...new Set((d.layers||[]).flatMap(l=>[...Object.keys(M.compositionElements(l.composition)||{}),...Object.keys(M.compositionElements(l.doping?.species_raw)||{})]))].sort();
 if(symbols.length){
  const legend=el('details',null,'element-colors');legend.append(el('summary','Element colors'));
  const chips=el('div',null,'element-color-chips');
  for(const symbol of symbols){const chip=el('span',symbol,'element-color-chip');chip.style.borderLeftColor='rgb('+M.elementColor(symbol).join(',')+')';chips.append(chip);}
  legend.append(chips);stackNode.append(legend);
 }
}
function scientificField(title,value,onChange,placeholder='1E18'){
 const label=el('label',title,'field'),input=el('input');
 const format=v=>typeof v==='number'&&Number.isFinite(v)?v.toExponential().replace('e+','E').replace('e','E'):v??'';
 input.type='text';input.placeholder=placeholder;input.value=format(value);input.disabled=!permitted();
 input.onchange=()=>{
  const text=input.value.trim().replace(/\s*([eE])\s*/,'$1');
  if(!text){input.value='';value=null;onChange(null);return;}
  const number=Number(text);
  if(!/^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)||!Number.isFinite(number)||number<0){
   input.value=format(value);say((title||'BEP')+' must be a non-negative number',true);return;
  }
  input.value=format(number);value=number;onChange(number);
 };
 label.append(input);return label;
}
function concentrationField(value,onChange){return scientificField('Expected concentration (cm⁻³)',value,onChange);}
function durationField(l){
 const wrap=el('div',null,'duration-field');wrap.append(el('span','Nominal time','subtle'));
 const row=el('div',null,'duration-inputs');
 let parts={minutes:null,seconds:null};
 try{parts=M.durationParts(l.planned_duration_s);}catch(e){wrap.append(el('p',e.message,'danger'));}
 const min=el('input'),sec=el('input');
 for(const [input,value,step,label] of [[min,parts.minutes,'1','min'],[sec,parts.seconds,'any','s']]){
  input.type='number';input.min='0';input.step=step;input.value=value??'';input.disabled=!permitted();
  const field=el('label',label,'field duration-unit');field.append(input);row.append(field);
 }
 const update=()=>{
  try{
   const total=M.durationSeconds(min.value===''?null:Number(min.value),sec.value===''?null:Number(sec.value));
   patchLayer({planned_duration_s:total});
   const p=M.durationParts(total);min.value=p.minutes??'';sec.value=p.seconds??'';
  }catch(e){say(e.message,true);}
 };
 min.onchange=sec.onchange=update;wrap.append(row);return wrap;
}
function choices(value,options){
 const vals=options.map(x=>x[0]);return value!=null&&value!==''&&!vals.includes(value)?[...options,[value,value+' (legacy)']]:options;
}
function patchLayer(p){action(v=>M.upsert(v,'layers',{id:selected,...p}),false)}
let layerDeleteSession=null;
function layerPanel(p){
 let bar=el('div',null,'row');bar.append(button('Substrate',()=>{selected=null;render()},false,selected===null?'active':''));for(const [i,l] of (d.layers||[]).entries())bar.append(button('Layer '+(i+1),()=>{selected=l.id;render()},false,l.id===selected?'active':''));bar.append(button('+ Add new layer',()=>{action(v=>M.addLayer(v));selected=d.layers.at(-1).id;render()},!permitted(),'primary'));p.append(bar);
 const l=(d.layers||[]).find(x=>x.id===selected);if(!l){p.append(el('h2','Substrate · Surface treatment'));preparationPanel(p);return;}
 const index=d.layers.findIndex(x=>x.id===l.id);
 const review=el('div',null,'row');
 review.style.gap='6px';
 const remove=button('Delete layer',()=>{
  if(!permitted()||selected!==l.id)return;
  const session={id:l.id,holder:d.holder_ref};
  layerDeleteSession=session;
  remove.disabled=true;
  const cancel=button('Cancel',()=>{
   if(layerDeleteSession!==session)return;
   layerDeleteSession=null;review.replaceChildren();remove.disabled=false;
  });
  const approve=button('Confirm deletion',()=>{
   if(layerDeleteSession!==session||!permitted()||selected!==session.id||d.holder_ref!==session.holder)return;
   layerDeleteSession=null;
   try{
    d=M.removeLayer(d,session.id);
    selected=d.layers[Math.min(index,d.layers.length-1)]?.id||null;
    dirty=true;say('Layer removed. Use Save to NOMAD to persist.');render();
   }catch(e){review.replaceChildren();remove.disabled=false;say(e.message,true);}
  },false,'delete-layer');
  review.replaceChildren(el('span','Delete Layer '+(index+1)+'?'),cancel,approve);
 },!permitted()||!!l.physical_layer_refs?.length,'delete-layer');
 if(l.physical_layer_refs?.length)remove.title='Cannot delete a layer linked to a physical NOMAD entry';
 bar.append(remove,review);
 p.append(el('h2','Layer parameters'));
 const grid=el('div',null,'fields layer-parameter-grid');
 const nested=(k,sub,v)=>patchLayer({[k]:{...(d.layers.find(x=>x.id===selected)[k]||{}),[sub]:v}});
 grid.append(field('Composition',l.composition,v=>patchLayer({composition:v})),durationField(l),field('Nominal thickness (nm)',l.nominal_thickness_nm,v=>patchLayer({nominal_thickness_nm:v}),'number'),field('T eurotherm (°C)',l.temperature_C?.T_ET,v=>nested('temperature_C','T_ET',v),'number'),field('T pyrometry (°C)',l.temperature_C?.T_pyro,v=>nested('temperature_C','T_pyro',v),'number'),field('T IR (°C)',l.temperature_C?.T_IR,v=>nested('temperature_C','T_IR',v),'number'),field('Dopant',l.doping?.species_raw,v=>nested('doping','species_raw',v)),field('Dopant cell T (°C)',l.doping?.cell_temperature_C,v=>nested('doping','cell_temperature_C',v),'number'),concentrationField(l.doping?.expected_concentration_cm3,v=>nested('doping','expected_concentration_cm3',v)),field('Rotation (rpm)',l.rotation_rpm,v=>patchLayer({rotation_rpm:v}),'number'),field('Angle (°)',l.angle_deg,v=>patchLayer({angle_deg:v}),'number'));p.append(grid);
 p.append(el('h3','Gas flow'));
 const controllers=['MFC1','MFC2'];
 // Preserve historical rows, but never invent a controller for an ambiguous row.
 function fixedFlows(source){
  const rows=M.clone(source||[]),used=new Set();
  const fixed=controllers.map(controller=>{
   const i=rows.findIndex((r,i)=>!used.has(i)&&r?.controller===controller);
   if(i>=0){used.add(i);return rows[i];}
   return {controller,gas:'',nominal_flow_sccm:null};
  });
  return [...fixed,...rows.filter((r,i)=>!used.has(i))];
 }
 const flows=fixedFlows(l.gas_flows);
 const update=(i,k,v,rerender=false)=>{
  const current=d.layers.find(x=>x.id===l.id);
  if(!permitted()||!current||selected!==l.id)return;
  const rows=fixedFlows(current.gas_flows);
  rows[i][k]=v;
  action(x=>M.upsert(x,'layers',{id:l.id,gas_flows:rows}),rerender);
 };
 const line=el('div',null,'row fixed-layer-gas');
 Object.assign(line.style,{gap:'6px',alignItems:'flex-end',justifyContent:'flex-start'});
 function compact(control,width){
  Object.assign(control.style,{flex:'0 0 '+width+'px',width:width+'px'});
  Object.assign(control.children[0].style,{width:'100%',minWidth:'0',height:'25px',padding:'2px',boxSizing:'border-box',fontSize:'11px'});
  return control;
 }
 for(const [i,controller] of controllers.entries()){
  const f=flows[i];
  line.append(compact(field(controller,f.gas,v=>update(i,'gas',v,true),'select',
   choices(f.gas,[['','—'],['O2','O₂'],['Ar','Ar'],['18O','¹⁸O'],['mixture','Mixture']])),50),
   compact(field('sccm',f.nominal_flow_sccm,v=>{
    if(v!==null&&v<0){say('Flow must be non-negative',true);return;}
    update(i,'nominal_flow_sccm',v);
   },'number'),50));
 }
 line.append(compact(field('RF power (W)',l.power_W,v=>patchLayer({power_W:v}),'number'),85));
 p.append(line);
 for(const [i,controller] of controllers.entries()){
  const f=flows[i];
  if(f.gas==='mixture'){
   const mix=el('div',null,'mixture');
   mix.append(el('span',controller+' mixture components · total flow','subtle'));
   for(const [g,title] of [['O2','O₂'],['Ar','Ar'],['18O','¹⁸O']]){
    const label=el('label',null,'row');
    label.append(check((f.mixture_components||[]).includes(g),checked=>{
     const current=fixedFlows(d.layers.find(x=>x.id===l.id).gas_flows)[i];
     const set=new Set(current.mixture_components||[]);
     if(checked)set.add(g);else set.delete(g);
     update(i,'mixture_components',[...set]);
    }),el('span',title));mix.append(label);
   }
   p.append(mix);
  }
  if(f.legacy_flow_field!=null)p.append(el('p',controller+' legacy flow (unverified): '+f.legacy_flow_field,'subtle'));
 }
 const legacy=flows.slice(2).filter(f=>f&&(f.gas||f.nominal_flow_sccm!=null||f.legacy_flow_field!=null||(f.mixture_components||[]).length));
 if(legacy.length){
  const notes=el('details');
  notes.append(el('summary','Historical gas entries (unchanged)'));
  for(const f of legacy)notes.append(el('div',JSON.stringify(f),'subtle'));
  p.append(notes);
 }
 p.append(field('Layer comment',l.comment,v=>patchLayer({comment:v}),'textarea'));
}
const BEP_CELLS = Object.freeze(['Al','Ba','Ge','GeO','In','La','Sb','Sn','SnO']);
function bepSourceField(b){
 const value=String(b.element||'');
 const other=b.source_selection==='other'||(value!==''&&!BEP_CELLS.includes(value));
 const wrap=el('div',null,'bep-source');
 const select=field('',other?'__other__':value,v=>{
  if(v==='__other__'){
   action(x=>M.upsert(x,'bep',{id:b.id,element:other?value:'',source_selection:'other'}));
  }else{
   action(x=>M.upsert(x,'bep',{id:b.id,element:v,source_selection:'cell'}));
  }
 },'select',[['','Select cell'],...BEP_CELLS.map(v=>[v,v]),['__other__','Other']]);
 wrap.append(select);
 if(other){
  const custom=field('',value,v=>action(x=>M.upsert(x,'bep',{id:b.id,element:v.trim(),source_selection:'other'}),false));
  const input=custom.children[0];input.placeholder='Element / compound';
  custom.style.marginTop='3px';wrap.append(custom);
 }
 return wrap;
}
function bepPanel(p,phase){
 p.append(el('h3',phase==='before'?'Before growth':'After growth'),el('p','Alle Messungen bleiben erhalten. Akzeptierte Werte können separat einzelnen Layern zugeordnet werden.'));
 let wrap=el('div',null,'tablewrap'), t=el('table'),h=el('tr');for(const k of ['Use','Element/source','Cell T (°C)','BEP (mbar)'])h.append(el('th',k));t.append(h);
 for(const b of (d.bep||[]).filter(x=>x.phase===phase)){const row=el('tr');let td=el('td');td.append(check(b.selected_by_grower,v=>action(x=>M.upsert(x,'bep',{id:b.id,selected_by_grower:v}),false)));row.append(td);for(const [k,type] of [['element','text'],['cell_temperature_C','number'],['bep_mbar','scientific']]){td=el('td');const update=v=>action(x=>M.upsert(x,'bep',{id:b.id,[k]:v}),false);td.append(k==='element'?bepSourceField(b):type==='scientific'?scientificField('',b[k],update,'1.4E-8'):field('',b[k],update,type));row.append(td);}t.append(row);}
 wrap.append(t);p.append(wrap,button('+ Add BEP ('+phase+')',()=>action(x=>M.addBep(x,phase)),!permitted(),'primary'));
}
function newComment(){
 if(!permitted())return;
 const draft={id:window.crypto?.randomUUID?.()||('local-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)),
  timestamp:new Date().toISOString(),author:d.grower||'',text:''};
 commentDrafts.push(draft);expanded.set('growth_log',true);if(logSection)logSection.open=true;render();
 const input=$('commentText');if(input){input.scrollIntoView?.({block:'center'});input.focus();}
}
function growthTimeLabel(utc){
 return Number.isFinite(Date.parse(utc))?new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'medium',timeZone:'Europe/Berlin'}).format(new Date(utc)):'Unknown time';
}
function growthElapsed(utc){
 const start=Date.parse(d.growth_start?.utc),time=Date.parse(utc);
 if(!Number.isFinite(start)||!Number.isFinite(time))return '—';
 const ms=time-start,sec=Math.floor(Math.abs(ms)/1000);
 return (ms<0?'-':'+')+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
}
function selectGrowthComment(item,checked){
 if(!permitted()||!Number.isFinite(Date.parse(item.utc)))return;
 if(!commentDrafts.some(c=>c.id===item.id)&&!(d.growth_log||[]).some(c=>c.id===item.id))return;
 action(x=>({...x,revision:x.revision+1,
  growth_start:checked?{utc:item.utc,author:item.author,comment_id:item.id}:null}));
}
function growthPanel(p){
 const heading=el('div',null,'growth-log-heading');
 Object.assign(heading.style,{display:'flex',gap:'8px',alignItems:'center',fontSize:'11px',fontWeight:'600',marginBottom:'4px'});
 const startLegend=el('span','Growth start');
 Object.assign(startLegend.style,{flex:'0 0 90px',textAlign:'center'});
 if(Number.isFinite(Date.parse(d.growth_start?.utc)))
  startLegend.title=growthTimeLabel(d.growth_start.utc);
 const timeLegend=el('span','Timestamp');
 timeLegend.style.flex='0 0 172px';
 const deltaLegend=el('span','Δt (min:s)');
 deltaLegend.style.flex='0 0 64px';
 heading.append(startLegend,timeLegend,deltaLegend,el('span','Comment'));
 p.append(heading);
 const rows=[
  ...(d.growth_log||[]).map(r=>({id:r.id,utc:r.event_time?.utc,author:r.author,text:r.comment,raw:r.event_time?.raw})),
  ...commentDrafts.map(draft=>({id:draft.id,utc:draft.timestamp,author:draft.author,text:draft.text,draft}))
 ];
 rows.sort((a,b)=>(Date.parse(a.utc)||0)-(Date.parse(b.utc)||0));
 const start=d.growth_start;
 const selectedStart=start?.comment_id||rows.find(c=>start?.utc&&c.utc===start.utc)?.id;
 for(const item of rows){
  const row=el('div',null,'comment-draft-row');
  const mark=el('label',null,'row');
  Object.assign(mark.style,{flex:'0 0 90px',justifyContent:'center',paddingTop:'5px'});
  const startCheck=check(item.id===selectedStart,checked=>selectGrowthComment(item,checked),!Number.isFinite(Date.parse(item.utc)));
  startCheck.title='Mark this comment as growth start';
  startCheck.setAttribute?.('aria-label','Mark this comment as growth start');
  mark.append(startCheck);
  const stamp=el('span',(item.raw&&!Number.isFinite(Date.parse(item.utc))?item.raw:growthTimeLabel(item.utc))+' · '+(item.author||'—'),'comment-timestamp');
  const elapsed=el('span',growthElapsed(item.utc),'comment-elapsed');
  Object.assign(elapsed.style,{flex:'0 0 64px',fontSize:'12px',paddingTop:'5px',fontVariantNumeric:'tabular-nums'});
  elapsed.title='Time relative to growth start (min:sec)';
  row.append(mark,stamp,elapsed);
  if(item.draft){
   const draft=item.draft,input=el('textarea');
   if(draft===commentDrafts.at(-1))input.id='commentText';
   input.placeholder='Comment';input.value=draft.text;input.disabled=!permitted();
   input.oninput=()=>{draft.text=input.value;};row.append(input);
   row.append(button('×',()=>{
    if(!permitted())return;
    if(d.growth_start?.comment_id===draft.id){
     d={...d,growth_start:null,revision:d.revision+1};dirty=true;
    }
    commentDrafts=commentDrafts.filter(c=>c!==draft);render();
   },!permitted(),'comment-remove'));
  }else{
   const comment=el('div',item.text||'—','comment');
   Object.assign(comment.style,{flex:'1',minWidth:'80px',padding:'5px 0'});
   row.append(comment);
  }
  p.append(row);
 }
 p.append(button('New comment',newComment,!permitted(),'primary'));
}
function qmsPanel(p){
 for(const q of (d.qms||[])){
  const box=el('div',null,'card');box.append(el('b',q.timestamp?.utc||q.timestamp?.raw||'Unknown time'));
  for(const c of q.channels||[])box.append(el('p',(c.species||'—')+' · '+(c.value_raw??'—')+' '+(c.unit||'')));
  p.append(box);
 }
 p.append(el('p','Historical values only. QMS entry and NOMAD integration follow later.'));
}
function accordion(p,key,title,build){
 const details=el('details',null,'eln-accordion');details.dataset.section=key;details.open=!!expanded.get(key);

 const summary=el('summary',title),body=el('div',null,'accordion-body');
 build(body);details.append(summary,body);p.append(details);return details;
}
let logSection=null;
function render(){
 layerDeleteSession=null;
 $('mode').textContent=view?'Edit view':'Read-only';$('mode').disabled=false;
 $('commentShortcut').disabled=!permitted();
 let p=$('panel');
 // Preserve the actual collapsed/open state even before a queued toggle event.
 for(const child of p.children)if(child.dataset?.section)expanded.set(child.dataset.section,child.open);
 p.replaceChildren();stackNode=null;
 if(!permitted()){
  const info=el('div',null,'card');info.append(el('p',!activeHolder&&!view?'Select a filled holder and enter Growth Run ID, grower and date.':'Read-only view.'));
  if(!view&&d.format_version===M.VERSION&&!M.editable(d))info.append(button('Lokale Arbeitskopie öffnen',()=>action(x=>M.reopenLocal(x))));
  p.append(info);
 }
 accordion(p,'holder','Sample holder · '+(d.holder_label||'—'),holderPanel);
 accordion(p,'bep','BEP measurements · before & after',body=>{
  const columns=el('div',null,'bep-columns');
  for(const phase of ['before','after']){const col=el('section',null,'bep-column');col.dataset.phase=phase;bepPanel(col,phase);columns.append(col);}
  body.append(columns);
 });
 logSection=accordion(p,'growth_log','Growth log · '+(d.growth_log||[]).length+' comments',growthPanel);
 accordion(p,'qms','QMS log',qmsPanel);
 accordion(p,'layers','Layer stack & editor',body=>{
  const layout=el('div',null,'layer-layout'),stack=el('div',null,'stack-column'),editor=el('div',null,'layer-editor');
  stack.append(el('h3','Layer stack'));stackNode=el('div');stack.append(stackNode);refreshStack();
  layerPanel(editor);layout.append(stack,editor);body.append(layout);
 });
 $('finish').disabled=!permitted();
 $('saveNomad').disabled=busy||!activeHolder||d.holder_ref!==activeHolder.holder_ref||d.format_version!==M.VERSION;
 $('saveNomadBottom').disabled=$('saveNomad').disabled;
}
$('commentShortcut').textContent='New comment';
$('commentShortcut').onclick=newComment;
// Two-stage confirmation; native modal disables the background. Every open
// creates a fresh review session. Cancel/Escape discards it without editing.
const finishDialog=$('finishDialog'), finishContent=$('finishContent');
let finishSession=null;
function resetFinish(){
 finishSession=null;finishContent.replaceChildren();
}
function cancelFinish(){
 resetFinish();
 if(finishDialog.open)finishDialog.close();
 $('finish').focus();
}
finishDialog.addEventListener('cancel',e=>{e.preventDefault();cancelFinish();});
finishDialog.addEventListener('close',()=>{if(!finishDialog.open)resetFinish();});
function finishStepOne(){
 if(!permitted()||finishDialog.open)return;
 if(pendingComments()||pendingPreparation()){say('Use Save to NOMAD before finishing.',true);return;}
 if((d.substrate_preparation||[]).some(e=>!e.process_ref)){say('Use Save to NOMAD and confirm completed surface treatments before finishing.',true);return;}
 try{
  const review=M.reviewFinish(d);
  finishSession={review,step:1};
  const session=finishSession;
  const title=el('h2','Finish local ELN draft?');title.id='finishTitle';
  const info=el('div',null,'card');
  info.append(el('p','Growth Run: '+(review.run||'—')),el('p','Revision: '+review.revision),
   el('p','ELN data: '+(dirty?'Local changes not exported':'No pending local edits')),
   el('p','Layer overview:'));
  review.layers.forEach((l,i)=>info.append(el('div','Layer '+(i+1)+' · '+l.composition)));
  if(!review.layers.length)info.append(el('p','No growth layers documented.'));
  const proceed=button('Continue',()=>{if(finishSession===session)finishStepTwo();},false,'primary');
  const cancel=button('Cancel',cancelFinish);
  const controls=el('div',null,'finish-controls');controls.append(cancel,proceed);
  finishContent.replaceChildren(el('p','Step 1 of 2 · Review','subtle'),title,
   el('p','Review the remaining documented layers before closing the ELN draft.'),info,
   el('p','No experiment or physical layers will be created in NOMAD.'),controls);
  finishDialog.showModal();cancel.focus();
 }catch(e){resetFinish();say(e.message,true);}
}
function finishStepTwo(){
 if(!finishDialog.open||finishSession?.step!==1)return;
 finishSession.step=2;
 const session=finishSession;
 const title=el('h2','Confirm Experiment Finalization');title.id='finishTitle';
 const consent=el('input');consent.type='checkbox';consent.checked=false;
 const label=el('label',null,'finish-consent');
 label.append(consent,el('span','I confirm that the documented growth layers correspond to the experiment.'));
 const submit=button('Confirm & Finish Experiment',()=>{
  if(!finishDialog.open||finishSession!==session||session.step!==2||!consent.checked||!permitted())return;
  submit.disabled=true;
  try{
   const next=M.finishReviewed(d,session.review,consent.checked);
   cancelFinish();d=next;dirty=true;
   say('Local draft closed. Export the JSON to keep this revision. No NOMAD changes.');
   render();
  }catch(e){cancelFinish();say(e.message,true);}
 },true,'finish-button');
 consent.onchange=()=>{submit.disabled=!consent.checked;};
 const cancel=button('Cancel',cancelFinish),controls=el('div',null,'finish-controls');
 controls.append(cancel,submit);
 finishContent.replaceChildren(el('p','Step 2 of 2 · Confirmation','subtle'),title,
  el('p','This closes the local ELN draft only. Server finalization is disabled until the existing normalizer workflow has been verified.'),label,controls);
 cancel.focus();
}
$('finish').onclick=finishStepOne;
$('open').onchange=async e=>{if(busy)return;const f=e.target.files[0];if(!f)return;if((dirty||pendingComments()||pendingPreparation())&&!confirm('Nicht exportierte lokale Änderungen verwerfen?')){e.target.value='';return;}try{d=M.load(JSON.parse(await f.text()));dirty=false;view=true;activeHolder=null;savedEnvelope=null;commentDrafts=[];prepState=blankPreparation();selected=d.layers?.[0]?.id||null;say('ELN-Dokument lokal geöffnet.');render();}catch(err){say(err.message,true);}e.target.value='';};
function materializeDraft(){
 let next=d;
 for(const c of commentDrafts){
  if(!c.text.trim()){
   if(d.growth_start?.comment_id===c.id)throw Error('Enter text for the growth-start comment before saving.');
   continue;
  }
  next=M.addComment(next,c.text,c.author,null,c.timestamp);
  next.growth_log.at(-1).id=c.id;
 }
 if(pendingPreparation()){
  if(!prepState.recipe)throw Error('Select a verified recipe before saving the surface treatment.');
  next=M.saveTreatmentDraft(next,prepState.recipe,prepState.params);
 }
 return next;
}
$('export').onclick=()=>{try{const snapshot=materializeDraft(),blob=new Blob([JSON.stringify(snapshot,null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=(d.growth_run_id||'eln').replace(/[^a-zA-Z0-9._-]/g,'_')+'_eln.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);say('JSON exportiert; keine NOMAD-Änderung.');}catch(e){say(e.message,true);}};
$('mode').onclick=()=>{view=!view;render()};window.addEventListener('beforeunload',event=>{if(dirty||pendingComments()||pendingPreparation()){event.preventDefault();event.returnValue='';}});
$('saveNomad').onclick=async()=>{
 if(busy||!activeHolder||d.holder_ref!==activeHolder.holder_ref||d.format_version!==M.VERSION)return;
 const canWriteProcesses=permitted();
 if(!canWriteProcesses&&(pendingComments()||pendingPreparation())){say("Return to edit mode before saving new inputs.",true);return;}
 try{
  const next=materializeDraft();
  if(next!==d){d=next;dirty=true;commentDrafts=[];prepState=blankPreparation();}
 }catch(e){say(e.message,true);return;}
 busy=true;render();
 try{
  // Persist the complete ELN snapshot first; retain stable treatment IDs for retries.
  savedEnvelope=await window.ELNNomad.saveDraft(d,activeHolder,savedEnvelope);
  dirty=false;
  const pending=(d.substrate_preparation||[]).filter(e=>!e.process_ref);
  if(canWriteProcesses&&pending.length){
   const names=pending.map(e=>e.recipe.name+' · '+e.targets.map(t=>t.position+' ('+t.substrate_id+')').join(', ')).join('\n');
   // A routine draft save must never claim that a planned treatment was performed.
   if(confirm('ELN saved. Confirm that these surface treatments have been completed?\n'+names+'\nOK creates native NOMAD processes and updates sample tags. Cancel keeps the ELN draft only.')){
    for(const event of pending){
     const entry=await window.ELNNomad.saveTreatment(d,event,activeHolder,window.PdiSampleLifecycle);
     d=M.markTreatmentSaved(d,event.id,entry.reference);dirty=true;
     savedEnvelope=await window.ELNNomad.saveDraft(d,activeHolder,savedEnvelope);dirty=false;
    }
   }else{say('ELN revision '+savedEnvelope.save_index+' saved. Surface treatment remains pending confirmation.');return;}
  }
  say('ELN revision '+savedEnvelope.save_index+' saved and verified in NOMAD.');
 }catch(e){say('Save: '+e.message,true);}finally{busy=false;render();}
};
$('saveNomadBottom').onclick=()=>$('saveNomad').onclick();
function bindingPanel(){
 const p=$('binding');p.replaceChildren();
 if(!live){p.append(el('p','NOMAD configuration unavailable.'));return;}
 const run=el('input');run.placeholder='Growth Run ID (e.g. m84414)';
 const grower=el('input');grower.placeholder='Grower';
 const date=el('input');date.type='date';date.value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date());
 const list=el('select');list.disabled=true;
 const status=el('p','Checking available filled holders…','subtle');
 const fields=el('div',null,'fields');
 for(const [name,input] of [['Filled holder',list],['Growth Run ID',run],['Grower',grower],['Date',date]]){
  const l=el('label',name,'field');l.append(input);fields.append(l);
 }
 p.append(fields,status);
 let catalog=[],preview=null,loading=false,applying=false,pendingApply=false;
 const inputs=[list,run,grower,date];
 const idOf=h=>h?.holder_entry_id||null;
 function fillOptions(wanted){
  const blank=el('option','Select filled holder');blank.value='';
  list.replaceChildren(blank);
  for(const h of catalog){
   const o=el('option',h.label+' · '+h.entry_id);o.value=h.entry_id;list.append(o);
  }
  list.value=catalog.some(h=>h.entry_id===wanted)?wanted:'';
  list.disabled=loading||applying||!catalog.length;
 }
 function syncFields(){
  fillOptions(idOf(activeHolder||preview));
  run.value=d.growth_run_id||'';grower.value=d.grower||'';
  if(d.experiment_date_raw)date.value=d.experiment_date_raw;
 }
 function signature(h){
  return JSON.stringify([...(h.positions||[])].sort((a,b)=>a.position.localeCompare(b.position))
   .map(x=>[x.position,x.usage,x.substrate_ref,x.insert_ref||null]));
 }
 async function applySelection(){
  if(loading){pendingApply=true;return;}
  if(busy||applying)return;
  const c={id:list.value,run:run.value.trim(),grower:grower.value.trim(),date:date.value};
  const complete=/^m[0-9]+$/i.test(c.run)&&!!c.grower&&!!c.date&&!!c.id;
  const same=activeHolder&&idOf(activeHolder)===c.id&&d.growth_run_id===c.run;
  if(same&&complete){
   if(M.editable(d)&&!view){
    if(d.grower!==c.grower||d.experiment_date_raw!==c.date){
     d={...d,grower:c.grower,experiment_date_raw:c.date,revision:d.revision+1};dirty=true;render();
    }
   }else syncFields();
   return;
  }
  const content=!!d.growth_start?.utc||['layers','bep','growth_log','qms','substrate_preparation'].some(k=>d[k]?.length);
  if((dirty&&(content||savedEnvelope)||pendingComments()||pendingPreparation())&&!confirm('Discard unsaved ELN changes and switch selection?')){
   syncFields();return;
  }
  const oldPreview=preview;
  applying=true;busy=true;inputs.forEach(x=>x.disabled=true);render();
  try{
   if(c.id&&!catalog.some(h=>h.entry_id===c.id))throw Error('Holder is no longer available.');
   if(c.id&&idOf(preview)!==c.id)preview=await window.ELNNomad.readHolder(c.id);
   if(!c.id)preview=null;
   let next=M.blank(c.run);
   Object.assign(next,preview||{},{grower:c.grower||null,experiment_date_raw:c.date});
   let saved=null;
   if(complete){
    const available=await window.ELNNomad.listHolders();
    if(!available.some(h=>h.entry_id===c.id))throw Error('Holder already assigned to an experiment.');
    const verified=await window.ELNNomad.readHolder(c.id);
    if(signature(verified)!==signature(preview))throw Error('Holder loadout changed. Select again.');
    preview=verified;Object.assign(next,verified);
    saved=await window.ELNNomad.loadDraft(c.run,verified);
    if(saved){
     next=M.load(saved.document);
     if(signature(next)!==signature(verified))throw Error('Saved ELN loadout differs. Manual review required.');
    }
   }
   d=next;activeHolder=complete?preview:null;savedEnvelope=saved;selected=d.layers?.[0]?.id||null;
   commentDrafts=[];prepState=blankPreparation();dirty=complete&&!saved;view=false;
   syncFields();
   status.textContent=complete?(saved?'Saved ELN revision '+saved.save_index+' loaded.':'ELN ready · Save to NOMAD when ready.'):
    (preview?'Holder loaded. Enter Growth Run ID, grower and date.':'Select an available filled holder.');
   say(status.textContent);
  }catch(e){status.textContent=e.message;preview=activeHolder||oldPreview;syncFields();say(e.message,true);}
  finally{applying=false;busy=false;inputs.slice(1).forEach(x=>x.disabled=false);fillOptions(idOf(activeHolder||preview));render();}
 }
 async function refreshCatalog(){
  if(loading||busy||applying)return;
  loading=true;list.disabled=true;
  const previous=idOf(activeHolder||preview);
  try{
   catalog=await window.ELNNomad.listHolders();
   fillOptions(previous);
   if(previous&&!catalog.some(h=>h.entry_id===previous)){
    status.textContent='Selected holder is no longer unassigned. Current ELN data retained.';
    return;
   }
   status.textContent=catalog.length+' unassigned filled holder(s).';
   if(!previous&&!view&&catalog.length===1)list.value=catalog[0].entry_id;
  }catch(e){catalog=[];fillOptions(null);status.textContent='Holder check failed: '+e.message;return;}
  finally{loading=false;list.disabled=!catalog.length;}
  if(pendingApply||!previous&&!view&&list.value){pendingApply=false;await applySelection();}
 }
 list.onchange=applySelection;
 for(const input of [run,grower,date])input.onchange=applySelection;
 const refreshVisible=()=>{
  if(document.hidden)return;
  if(window.frameElement&&window.frameElement.getClientRects().length===0)return;
  refreshCatalog();
 };
 window.addEventListener('focus',refreshVisible);
 document.addEventListener?.('visibilitychange',refreshVisible);
 // The PDI Lab keeps its iframes alive while navigating between apps.
 if(typeof MutationObserver!=='undefined'&&window.frameElement){
  new MutationObserver(refreshVisible).observe(window.frameElement,{attributes:true,attributeFilter:['class','style','hidden']});
 }
 refreshCatalog();
}
bindingPanel();
render();
})();
