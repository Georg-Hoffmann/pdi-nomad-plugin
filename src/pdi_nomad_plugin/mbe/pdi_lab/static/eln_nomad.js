(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.ELNNomad=api.client(root.NOMAD_API_BASE,root.fetch.bind(root));})(typeof window==='undefined'?null:window,function(){
'use strict';
const FILLED='pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI';
const EMPTY='pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI';
const CLEANING_RECIPES=['pdi_nomad_plugin.general.schema.CleaningRecipePDI','nomad_material_processing.general.CleaningRecipe'];
const ANNEALING_RECIPES=['pdi_nomad_plugin.general.schema.AnnealingRecipePDI','nomad_material_processing.general.AnnealingRecipe'];
function annealingChamber(data){
 if(!ANNEALING_RECIPES.includes(data?.m_def))return null;
 const place=data.location||(Array.isArray(data.instruments)&&data.instruments[0]?.name);
 const key=String(place||'').trim().toLowerCase();
 const locations={'gc':'GC','mbe_gc':'GC','mbe growth chamber':'GC','mbe8 growth chamber':'GC',
  'mc':'MC','mbe_mc':'MC','mbe middle chamber':'MC','mbe8 middle chamber':'MC','mbe 2nd transfer chamber':'MC'};
 return Object.hasOwn(locations,key)?locations[key]:null;
}
const validUsage=['substrate','si_dummy','sapphire_dummy'];
const refIdentity=(link,contextUpload)=>{
 if(link&&typeof link==='object')link=link.reference;
 if(typeof link!=='string')return null;
 const m=/(?:^|\/)uploads\/([^/]+)\/archive\/([^/#]+)#\/?data$/.exec(link);
 const same=/(?:^|\/)upload\/archive\/([^/#]+)#\/?data$/.exec(link);
 const u=m?.[1]||(same&&contextUpload),e=m?.[2]||same?.[1];
 return u&&e?{upload_id:u,entry_id:e,reference:'../uploads/'+u+'/archive/'+e+'#data'}:null;
};
const sameRef=(a,b)=>a&&b&&a.upload_id===b.upload_id&&a.entry_id===b.entry_id;
function mergeUsage(processed,source,upload){
 const phys=refIdentity(processed.substrate_holder,upload);
 if(processed.m_def!==FILLED||source.m_def!==FILLED||!sameRef(phys,refIdentity(source.substrate_holder,upload))||processed.lab_id!==source.lab_id)
  throw Error('Raw Filled Holder does not match processed archive');
 if(!Array.isArray(processed.positions)||!Array.isArray(source.positions))throw Error('Missing holder positions');
 const raw=new Map();
 for(const p of source.positions){if(!p.name||raw.has(p.name))throw Error('Missing or duplicate raw holder position');raw.set(p.name,p);}
 if(raw.size!==processed.positions.length)throw Error('Raw and processed holder position counts differ');
 const seen=new Set();
 return processed.positions.map(p=>{
  if(!['A','B','C','D','E'].includes(p.name)||seen.has(p.name)||!raw.has(p.name))throw Error('Holder position mismatch: '+p.name);
  seen.add(p.name);
  const original=raw.get(p.name),u=original.position_usage;
  if(u!=null&&!validUsage.includes(u))throw Error('Invalid position_usage at '+p.name);
  if(p.position_usage&&u&&p.position_usage!==u)throw Error('Conflicting position_usage at '+p.name);
  const ref=refIdentity(p.substrate,upload),orig=refIdentity(original.substrate,upload);
  if(p.substrate&&!ref||original.substrate&&!orig||Boolean(ref)!==Boolean(orig)||ref&&!sameRef(ref,orig))throw Error('Substrate reference mismatch at '+p.name);
  const usage=u||p.position_usage||(ref?'substrate':null);
  if(usage&&!validUsage.includes(usage)||usage==='substrate'&&!ref||usage!=='substrate'&&ref)throw Error('Substrate occupancy mismatch at '+p.name);
  return {...p,position_usage:usage};
 });
}
function rawPath(path,mainfile=''){
 if(typeof path!=='string'||!path)return null;
 let p=path.replace(/^\.\//,'');
 if(!p.includes('/')&&mainfile.includes('/'))p=mainfile.slice(0,mainfile.lastIndexOf('/')+1)+p;
 const parts=p.split('/');
 if(parts.some(x=>!x||x==='.'||x==='..'||x.includes('\\')))return null;
 return parts.map(encodeURIComponent).join('/');
}
function sizeLabel(g){
 if(!g||typeof g!=='object')return null;
 const mm=value=>{
  if(value==null||value==='')return null;
  let v=typeof value==='object'?value.magnitude:value;
  if(typeof v==='string'&&v.trim()!=='')v=Number(v);
  if(typeof v!=='number'||!Number.isFinite(v)||v<=0)return null;
  const u=typeof value==='object'?(value.unit||value.units||'m'):'m';
  const factor={m:1000,meter:1000,metre:1000,mm:1,millimeter:1,millimetre:1,um:0.001,micrometer:0.001,nm:0.000001,nanometer:0.000001}[u];
  return factor?Number((v*factor).toPrecision(8)):null;
 };
 const type=String(g.m_def||'').split('.').pop(),h=mm(g.height);
 if(type==='SquareCuboid'||type==='RectangleCuboid'){
  const w=mm(g.width),l=mm(g.length)??(type==='SquareCuboid'?w:null);
  return w!=null&&l!=null?[l,w,...(h!=null?[h]:[])].join(' × ')+' mm':null;
 }
 if(type==='Cylinder'||type==='CylinderSector'){
  const r=mm(g.radius);if(r==null)return null;
  const label='Ø '+Number((2*r).toPrecision(8))+' mm'+(h!=null?' × '+h+' mm':'');
  if(type==='Cylinder')return label;
  const angle=Number(g.central_angle?.magnitude??g.central_angle);
  return Number.isFinite(angle)&&angle>0&&angle<=360?label+' · '+angle+'° sector':null;
 }
 return null;
}
function client(base,fetcher){
 if(typeof base!=='string'||!base.startsWith('/'))throw Error('NOMAD API base unavailable');
 async function request(path,options){
  const r=await fetcher(base+path,options);
  if(!r.ok)throw Error('NOMAD '+path+' HTTP '+r.status);
  return r.json();
 }
 async function list(query){
  const rows=[],seen=new Set();let cursor;
  for(let page=0;page<1000;page++){
   const r=await request('/entries/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner:'visible',query,required:{include:['entry_id','entry_name','upload_id']},pagination:{page_size:100,...(cursor?{page_after_value:cursor}:{})}})});
   if(!Array.isArray(r.data))throw Error('Catalog search incomplete');
   for(const e of r.data)rows.push({entry_id:e.entry_id,label:e.entry_name||e.entry_id});
   cursor=r.pagination?.next_page_after_value;
   if(!cursor)return rows;
   if(seen.has(cursor))throw Error('Catalog pagination stalled');
   seen.add(cursor);
  }
  throw Error('Catalog pagination incomplete');
 }
 async function listHolders(){
  const holders=await list({entry_type:'FilledSubstrateHolderPDI'});
  const used=new Set();
  for(let i=0;i<holders.length;i+=100){
   const ids=holders.slice(i,i+100).map(h=>h.entry_id);
   const experiments=await list({and:[
    {entry_type:'ExperimentMbePDI'},
    {'entry_references.target_entry_id':{any:ids}}
   ]});
   for(const e of experiments){
    const a=await archive(e.entry_id);
    if(a.data.m_def!=='pdi_nomad_plugin.mbe.processes.ExperimentMbePDI')
     throw Error('Unexpected experiment schema');
    const link=a.data.substrate_holder;
    if(!link||typeof link==='object'&&!link.reference)continue;
    const ref=refIdentity(link,a.metadata.upload_id);
    if(!ref)throw Error('Unresolved experiment holder reference');
    used.add(ref.entry_id);
   }
  }
  return holders.filter(h=>!used.has(h.entry_id));
 }
 async function listAnnealingRecipes(){
  const rows=await list({entry_type:{any:['AnnealingRecipe','AnnealingRecipePDI']}});
  const result=[];
  // Read only the recipe archives, not experiments; bounded concurrency.
  for(let i=0;i<rows.length;i+=8){
   const batch=await Promise.all(rows.slice(i,i+8).map(async r=>{
    const a=await archive(r.entry_id),chamber=annealingChamber(a.data);
    return chamber?{...r,label:a.data.name||r.label,chamber}:null;
   }));
   result.push(...batch.filter(Boolean));
  }
  return result.sort((a,b)=>a.chamber.localeCompare(b.chamber)||a.label.localeCompare(b.label));
 }
 async function archive(id){
  const r=await request('/entries/'+encodeURIComponent(id)+'/archive',{cache:'no-store'});
  const a=r.data?.archive||r.archive;
  if(!a?.data||!a.metadata?.upload_id||a.metadata.entry_id&&a.metadata.entry_id!==id)throw Error('Archive inaccessible or mismatched: '+id);
  return a;
 }
 async function linked(ref){
  const a=await archive(ref.entry_id);
  if(a.metadata.upload_id!==ref.upload_id)throw Error('Referenced upload does not match archive');
  return a;
 }
 function imageUrl(image){
  if(!image||typeof image.upload_id!=='string')return null;
  const path=rawPath(image.path,image.mainfile||'');
  return path?base+'/uploads/'+encodeURIComponent(image.upload_id)+'/raw/'+path:null;
 }
 async function readCleaningRecipe(id){
  const a=await archive(id);
  if(!CLEANING_RECIPES.includes(a.data.m_def))throw Error('Not a verified cleaning recipe');
  return {reference:'../uploads/'+a.metadata.upload_id+'/archive/'+id+'#data',name:a.data.name||a.data.lab_id||id,snapshot:a.data};
 }
 async function readAnnealingRecipe(id){
  const a=await archive(id),chamber=annealingChamber(a.data);
  if(!chamber)throw Error('Only MBE GC / MC annealing recipes are allowed');
  return {reference:'../uploads/'+a.metadata.upload_id+'/archive/'+id+'#data',
   name:a.data.name||a.data.lab_id||id,chamber,snapshot:a.data};
 }
 async function readHolder(id){
  const a=await archive(id),h=a.data,upload=a.metadata.upload_id;
  if(h.m_def!==FILLED||!Array.isArray(h.positions)||!a.metadata.mainfile)throw Error('Not a verified filled holder');
  const phys=refIdentity(h.substrate_holder,upload);
  if(!phys)throw Error('Physical holder reference missing or unsupported');
  const physical=await linked(phys);
  if(physical.data.m_def!==EMPTY)throw Error('Physical holder reference is not an Empty Holder');
  const path=rawPath(a.metadata.mainfile);
  if(!path)throw Error('Invalid original holder file path');
  const raw=await request('/uploads/'+encodeURIComponent(upload)+'/raw/'+path,{cache:'no-store'});
  const rows=mergeUsage(h,raw.data||{},upload);
  const positions=[];
  for(const p of rows){
   const ref=refIdentity(p.substrate,upload),insert=refIdentity(p.insert_reduction,upload);
   const item={position:p.name,substrate_ref:ref?.reference||null,substrate_id:null,substance:null,usage:p.position_usage,insert:null,size:null,raw_position:p};
   if(ref){
    const sample=await linked(ref);
    item.substrate_id=sample.data.lab_id||sample.data.name||ref.entry_id;
    item.substance=sample.data.components?.map(c=>c.pure_substance?.molecular_formula||c.pure_substance?.name||c.name).filter(Boolean).join(' + ')||null;
    const hkl=sample.data.crystal_properties?.surface_orientation?.hkl_reciprocal;
   const indices=hkl&&['h_index','k_index','l_index'].map(k=>hkl[k]);
   if(indices&&indices.every(Number.isSafeInteger)&&indices.some(n=>n!==0)){
    item.orientation='('+indices.join(indices.every(n=>n>=0&&n<=9)?'':' ')+')';
   }
   item.raw_geometry=sample.data.geometry||null;
    item.size=sizeLabel(item.raw_geometry);
   }
   if(insert){
    const entry=await linked(insert);
    item.insert=entry.data.lab_id||entry.data.name||insert.entry_id;
    item.insert_ref=insert.reference;
   }else if(p.insert_reduction)throw Error('Unresolved insert reference at '+p.name);
   positions.push(item);
  }
  const image=physical.data.image?{upload_id:physical.metadata.upload_id,mainfile:physical.metadata.mainfile,path:physical.data.image}:null;
  return {holder_ref:'../uploads/'+upload+'/archive/'+id+'#data',holder_label:h.lab_id||h.name||id,holder_entry_id:id,
   filled_holder_tags:h.tags||[],physical_holder_tags:physical.data.tags||[],physical_holder_ref:phys.reference,physical_holder_label:physical.data.lab_id||physical.data.name||phys.entry_id,holder_image:image,holder_occupancy_verified:true,positions};
 }
 // Append-only revisions, not archive mainfiles. Reuse NOMAD access control.
 function draftLocation(run,holder){
  if(typeof run!=='string'||!/^m[0-9]+$/i.test(run))throw Error('Invalid growth run ID');
  const ref=refIdentity(holder?.holder_ref);
  if(!ref||holder.holder_occupancy_verified!==true)throw Error('Verified holder required');
  return {run:run.toLowerCase(),ref};
 }
 const draftName=(run,index)=>'pdi_eln__'+run+'__r'+String(index).padStart(6,'0')+'.json';
 const sameDocument=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 async function readDraftFile(location,index){
  const filename=draftName(location.run,index);
  const path='/uploads/'+encodeURIComponent(location.ref.upload_id)+'/raw/'+filename;
  const r=await fetcher(base+path,{cache:'no-store'});
  if(r.status===404)return null;
  if(!r.ok)throw Error('ELN revision read HTTP '+r.status);
  const v=await r.json();
  if(v?.kind!=='pdi-eln-draft'||v.save_index!==index||v.run!==location.run||
    v.holder_ref!==location.ref.reference||v.document?.holder_ref!==location.ref.reference||
    String(v.document?.growth_run_id).toLowerCase()!==location.run)
   throw Error('ELN file identity mismatch: '+filename);
  return v;
 }
 async function loadDraft(run,holder){
  const location=draftLocation(run,holder);let latest=null;
  for(let i=1;i<=500;i++){
   const current=await readDraftFile(location,i);
   if(!current)return latest;
   latest=current;
  }
  throw Error('Too many ELN revisions; administrator review required');
 }
 async function saveDraft(document,holder,expected){
  const location=draftLocation(document.growth_run_id,holder);
  if(document.holder_ref!==location.ref.reference)throw Error('Draft holder identity changed');
  const latest=await loadDraft(document.growth_run_id,holder);
  if(!sameDocument(latest,expected??null))throw Error('ELN was changed by another writer. Reopen or export your draft; nothing overwritten.');
  if(latest&&sameDocument(latest.document,document))return latest;
  const index=(latest?.save_index||0)+1;
  if(index>500)throw Error('Revision limit reached');
  const envelope={kind:'pdi-eln-draft',run:location.run,holder_ref:location.ref.reference,
   save_index:index,saved_at:new Date().toISOString(),document:JSON.parse(JSON.stringify(document))};
  const params=new URLSearchParams({file_name:draftName(location.run,index),overwrite_if_exists:'false',trigger_processing:'false'});
  const path='/uploads/'+encodeURIComponent(location.ref.upload_id)+'/raw/?'+params.toString();
  let response;
  try{response=await fetcher(base+path,{method:'PUT',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(envelope,null,2)+'\n'});}
  catch(e){throw Error('NOMAD save outcome unknown; reopen the run before retrying: '+e.message);}
  if(!response.ok)throw Error('ELN save failed: HTTP '+response.status+'. Existing files were not overwritten. Reopen before retrying.');
  const readback=await readDraftFile(location,index);
  if(!sameDocument(readback,envelope))throw Error('ELN save could not be verified; reopen the run before retrying');
  return readback;
 }
 // Native archive creation is resumable: the event identifier determines
 // one filename; a retry verifies an existing raw file instead of overwriting.
 async function rawArchive(upload,filename){
  const path='/uploads/'+encodeURIComponent(upload)+'/raw/'+encodeURIComponent(filename);
  const r=await fetcher(base+path,{cache:'no-store'});
  if(r.status===404)return null;
  if(!r.ok)throw Error('Archive raw read HTTP '+r.status);
  return r.json();
 }
 async function indexedArchive(upload,filename){
  const rows=await request('/entries/query',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({owner:'visible',query:{upload_id:upload,mainfile:filename},
    required:{include:['entry_id','upload_id','mainfile']},pagination:{page_size:2}})});
  if(!Array.isArray(rows.data)||rows.data.length>1)throw Error('Native archive identity ambiguous');
  const e=rows.data[0];
  if(!e)return null;
  if(e.upload_id!==upload||e.mainfile!==filename||!e.entry_id)throw Error('Native archive identity mismatch');
  return e.entry_id;
 }
 async function ensureNativeArchive(upload,filename,data,verify,beforeWrite){
  if(!/^[-\w.]+\.archive\.json$/.test(filename))throw Error('Invalid archive filename');
  const existing=await rawArchive(upload,filename);
  if(existing&&!sameDocument(existing.data,data))throw Error('An existing raw archive conflicts with this ELN event. No overwrite.');
  if(!existing){
   await beforeWrite?.();
   const params=new URLSearchParams({file_name:filename,overwrite_if_exists:'false',trigger_processing:'true',wait_for_processing:'true',include_archive:'true'});
   let response;
   try{response=await fetcher(base+'/uploads/'+encodeURIComponent(upload)+'/raw/?'+params.toString(),{method:'PUT',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({data},null,2)});}
   catch(e){throw Error('Archive upload outcome unknown; reopening this same event can safely check its file: '+e.message);}
   if(!response.ok)throw Error('Archive upload HTTP '+response.status+'. Do not create a new event; retry this saved event.');
   const result=await response.json(),errors=result.processing?.entry?.errors||[];
   if(errors.length)throw Error('Native archive exists but processing failed: '+errors.join('; '));
   const raw=await rawArchive(upload,filename);
   if(!sameDocument(raw?.data,data))throw Error('New raw archive could not be verified');
  }
  for(let i=0;i<20;i++){
   const id=await indexedArchive(upload,filename);
   if(id){
    const a=await linked({upload_id:upload,entry_id:id});
    if(!verify(a.data))throw Error('Processed archive references differ; do not re-upload');
    return {entry_id:id,upload_id:upload,reference:'../uploads/'+upload+'/archive/'+id+'#data'};
   }
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw Error('Native archive file exists but indexing is pending; retry the same ELN event later');
 }
 async function verifyTreatmentTags(targets,life,apply,tag){
  for(const t of targets){
   const ref=refIdentity(t.reference);
   if(!ref)throw Error('Invalid treatment target reference');
   const a=await linked(ref),old=a.data;
   if(![life.SUBSTRATE,life.STACK].includes(old.m_def)||old.lab_id!==t.substrate_id)throw Error('Sample identity mismatch: '+t.substrate_id);
   if(old.tags!=null&&!Array.isArray(old.tags))throw Error('Unexpected sample tags');
   const tags=[...new Set([...(old.tags||[]),'processed',tag])],changes=[];
   if(old.processed!==true)changes.push({path:'data/processed',action:'upsert',new_value:true});
   if(!sameDocument(tags,old.tags||[]))changes.push({path:'data/tags',action:'upsert',new_value:tags});
   if(changes.length&&apply){
    const result=await request('/entries/'+encodeURIComponent(ref.entry_id)+'/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({changes})});
    if(result.entry_id!==ref.entry_id)throw Error('Unexpected edited sample identity');
   }
   if(apply){
    const next=(await linked(ref)).data;
    if(next.lab_id!==t.substrate_id||next.processed!==true||!tags.every(t=>(next.tags||[]).includes(t)))throw Error('Treatment archive exists, sample tag verification pending: '+t.substrate_id);
   }
  }
 }
 async function saveTreatment(doc,event,holder,life){
  // Legacy cleaning events retain their original type and deterministic filename.
  const schema=event.recipe?.snapshot?.m_def;
  const isAnnealing=ANNEALING_RECIPES.includes(schema);
  if(!isAnnealing&&!CLEANING_RECIPES.includes(schema))throw Error('Unrecognized treatment recipe type');
  if(isAnnealing&&!annealingChamber(event.recipe.snapshot))throw Error('Only MBE GC / MC annealing recipes are allowed');
  const kind=isAnnealing?'annealing':'cleaning',label=isAnnealing?'Annealing':'Cleaning';
  const tag=isAnnealing?'annealed':'cleaned';
  const location=draftLocation(doc.growth_run_id,holder);
  if(doc.holder_ref!==location.ref.reference||event.holder_ref!==location.ref.reference)throw Error('Treatment holder identity mismatch');
  if(!life?.load||!life.SUBSTRATE||!life.STACK)throw Error('Sample lifecycle validation unavailable');
  if(!/^[-\w]+$/.test(event.id||'')||!Number.isFinite(Date.parse(event.timestamp?.utc)))throw Error('Invalid treatment event identity or time');
  if(Date.parse(event.timestamp.utc)>Date.now())throw Error('Treatment timestamp is in the future');
  const current=await readHolder(location.ref.entry_id);
  const targetSignature=rows=>JSON.stringify(rows.map(t=>[t.position,t.substrate_id,t.reference]).sort((a,b)=>a[0].localeCompare(b[0])));
  const expected=current.positions.filter(p=>p.usage==='substrate').map(p=>({position:p.position,substrate_id:p.substrate_id,reference:p.substrate_ref}));
  if(!expected.length||!Array.isArray(event.targets)||targetSignature(expected)!==targetSignature(event.targets))throw Error('Treatment targets do not match the verified holder loadout');
  const refs=event.targets.map(t=>refIdentity(t.reference));
  if(refs.some(r=>!r)||new Set(refs.map(r=>r.entry_id)).size!==refs.length)throw Error('Invalid or duplicate treatment targets');
  const recipe=refIdentity(event.recipe?.reference);
  if(!recipe)throw Error('Invalid recipe reference');
  const data={m_def:'nomad_material_processing.general.'+label,
   name:label+' - '+event.targets.length+' substrate'+(event.targets.length===1?'':'s'),
   datetime:new Date(event.timestamp.utc).toISOString(),recipe:recipe.reference,
   samples:event.targets.map((t,i)=>({name:t.substrate_id,lab_id:t.substrate_id,reference:refs[i].reference}))};
  const notes=[event.parameters?.comment||'','ELN growth run: '+doc.growth_run_id,'ELN '+kind+' event: '+event.id];
  const paramTitles={temperature_C:'Substrate temperature (°C)',duration_s:'Duration (s)',flow_sccm:'Flow (sccm)',power_W:'RF power (W)',gas:'Gas',controller:'MFC'};
  for(const [key,label] of Object.entries(paramTitles)){
   const value=event.parameters?.[key];if(value!=null&&value!=='')notes.push((event.treatment_format_version===3?'Additional ':'Actual ')+label+': '+value);
  }
  // Versioned machine-readable payload, in the existing description quantity.
  // Leave older event archives byte-compatible for retry.
  let structuredLine=null;
  if([1,2,3].includes(event.treatment_format_version)){
   const supplemental=event.treatment_format_version>=2;
   const allowed=event.treatment_format_version===3?['gas_flows','comment','power_W']:['gas_flows','comment'];
   if(supplemental&&Object.keys(event.parameters||{}).some(k=>!allowed.includes(k)))throw Error('Recipe parameters cannot be overridden');
   const power=event.parameters?.power_W;
   if(event.treatment_format_version===3&&power!=null&&(typeof power!=='number'||!Number.isFinite(power)||power<0))throw Error('Invalid RF power');
   if(!Array.isArray(event.parameters?.gas_flows)||event.parameters.gas_flows.length!==2||
      !event.recipe_parameters)throw Error('Incomplete structured treatment record');
   for(const [i,row] of event.parameters.gas_flows.entries()){
    if(!row||![null,'O2','Ar','18O'].includes(row.gas)||![null,'MFC1','MFC2'].includes(row.controller)||
       (row.flow_sccm!==null&&(typeof row.flow_sccm!=='number'||!Number.isFinite(row.flow_sccm)||row.flow_sccm<0)))throw Error('Invalid gas flow row');
    if(supplemental&&row.controller!=='MFC'+(i+1))throw Error('MFC row identity mismatch');
    if(supplemental?(row.gas!==null||row.flow_sccm!==null):[row.gas,row.controller,row.flow_sccm].some(v=>v!==null))
     notes.push((supplemental?'Additional gas flow ':'Actual gas flow ')+(i+1)+': '+[row.gas,row.controller,row.flow_sccm===null?null:row.flow_sccm+' sccm'].filter(v=>v!==null).join(' · '));
   }
   structuredLine='PDI_ELN_SURFACE_TREATMENT_V'+event.treatment_format_version+'='+JSON.stringify({
    format_version:event.treatment_format_version,event_id:event.id,growth_run_id:doc.growth_run_id,holder_ref:event.holder_ref,
    recipe_ref:recipe.reference,targets:event.targets,timestamp:event.timestamp,
    recipe_parameters:event.recipe_parameters,[supplemental?'additional_parameters':'actual_parameters']:event.parameters
   });
   notes.push(structuredLine);
  }
  data.description=notes.filter(Boolean).join('\n');
  const filename='pdi_eln__'+location.run+'__'+kind+'_'+event.id+'.archive.json';
  const verify=a=>a.m_def===data.m_def&&sameRef(refIdentity(a.recipe,location.ref.upload_id),recipe)&&
   Date.parse(a.datetime)===Date.parse(data.datetime)&&Array.isArray(a.samples)&&a.samples.length===refs.length&&
   refs.every(r=>a.samples.some(t=>sameRef(refIdentity(t,location.ref.upload_id),r)))&&
   (!structuredLine||String(a.description||'').includes(structuredLine));
  const before=async()=>{
   const freshTags=current.filled_holder_tags,physicalTags=current.physical_holder_tags;
   if(!Array.isArray(freshTags)||!freshTags.includes('fresh')||freshTags.includes('grown')||
      !Array.isArray(physicalTags)||!physicalTags.includes('filled')||
      physicalTags.some(t=>['empty','grown','ungrown'].includes(t)))
    throw Error('Treatment requires a fresh Filled Holder and an occupied physical holder. Verify the holder in New MBE Experiment.');
   const freshRecipe=await (isAnnealing?readAnnealingRecipe:readCleaningRecipe)(recipe.entry_id);
   if(freshRecipe.reference!==recipe.reference||!sameDocument(freshRecipe.snapshot,event.recipe.snapshot))throw Error('Treatment recipe has changed; select it again and verify the actual treatment');
   const fresh=await life.load(base);
   for(const r of refs){
    const sample=fresh.byId.get(r.entry_id);
    if(!sample||!fresh.available(sample))throw Error('Sample no longer available: '+r.entry_id);
   }
   await verifyTreatmentTags(event.targets,life,false,tag);
   const endpoint=base.replace(/\/api\/v1$/,'')+'/dashboards/processing/validate-process';
   const preflight=await fetcher(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({data})});
   const result=await preflight.json();
   if(!preflight.ok||result.valid!==true||result.schema!==data.m_def)throw Error('Original NOMAD treatment validation failed: '+JSON.stringify(result.detail||result));
  };
  const entry=await ensureNativeArchive(location.ref.upload_id,filename,data,verify,before);
  await verifyTreatmentTags(event.targets,life,true,tag);
  return entry;
 }
 return {listHolders,readHolder,imageUrl,listAnnealingRecipes,readAnnealingRecipe,readCleaningRecipe,loadDraft,saveDraft,ensureNativeArchive,saveTreatment};
}
return {client,refIdentity,mergeUsage,sizeLabel,rawPath,annealingChamber};
});
