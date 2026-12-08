/* Read-only sample dossier. Only explicit references establish identity. */
(function(root, factory) {
    const api = factory(root);
    if (typeof module !== 'undefined') module.exports = api;
    if (root) root.PdiSampleDetails = api;
})(typeof window !== 'undefined' ? window : null, function(root) {
    'use strict';
    const METHODS = ['Overview','Layer structure','Process history','Growth','Shutters','RHEED','Reflectometry','Pyrometry','AFM','XRD','Hall','XPS','Light microscopy'];
    const labels = {sample_cut:'Cutting',cleaning:'Cleaning',annealing:'Annealing',backside_coating:'Back coating'};
    const processTypes = {
        cleaning:'nomad_material_processing.general.Cleaning',
        annealing:'nomad_material_processing.general.Annealing',
        backside_coating:'pdi_nomad_plugin.general.schema.BackSideCoatingPDI'
    };
    const refId = r => typeof r === 'object' && r ? refId(r.reference) :
        typeof r === 'string' ? r.match(/\/archive\/([^/#?]+)/)?.[1] || null : null;
    const nameOf = e => e?.data?.lab_id || e?.data?.name || e?.entry_name || e?.entry_id || 'Unknown';
    const dateOf = d => d.datetime || d.starting_time || d.start_time || d.ending_time || '';
    // Group under the run that produced the sample, not all ancestral runs.
    function growthGroups(life, stackType) {
        const direct = new Map(), groups = new Map();
        for (const exp of life.experiments || []) {
            const run = exp.data.lab_id;
            if (!run) continue;
            for (const output of exp.data.samples || []) {
                const id = refId(output);
                if (!id) continue;
                if (!direct.has(id)) direct.set(id,new Set());
                direct.get(id).add(run);
            }
        }
        const compare = (a,b) => a.localeCompare(b,undefined,{numeric:true});
        for (const entry of life.samples || []) {
            if (entry.data.m_def !== stackType) continue;
            const id = entry.entry_id;
            const runs = new Set(), seen = new Set(), pending = [id];
            while (pending.length) {
                const next = pending.pop();
                if (seen.has(next)) continue;
                seen.add(next);
                if (direct.has(next)) {
                    for (const run of direct.get(next)) runs.add(run);
                } else pending.push(...(life.parents.get(next) || []));
            }
            for (const run of runs) {
                if (!groups.has(run)) groups.set(run,[]);
                groups.get(run).push({id,name:nameOf(entry)});
            }
        }
        return [...groups].sort(([a],[b])=>compare(a,b)).map(([run,samples])=>({
            run,samples:samples.sort((a,b)=>compare(a.name,b.name))
        }));
    }
    const formatNumber = n => {
        const rounded = Number(n.toPrecision(8));
        return Math.abs(rounded)>=1e6 || (rounded!==0 && Math.abs(rounded)<1e-3)
            ? rounded.toExponential() : String(rounded);
    };
    const finite = n => typeof n === 'number' && Number.isFinite(n);
    function layerSummary(link, entry) {
        const name = entry ? nameOf(entry) : link.name || link.lab_id || refId(link) || 'Layer';
        if (!entry || !entry.data?.m_def) return {name,missing:true};
        const d = entry.data;
        const material = [...new Set((d.components || []).map(c=>
            c.pure_substance?.molecular_formula || c.pure_substance?.name || c.name).filter(Boolean))].join(' + ');
        const height = d.geometry?.height;
        const thickness = finite(height) && height >= 0 ? formatNumber(height*1e9)+' nm' : 'Not specified';
        // The dashboard stores nominal doping as labelled description lines.
        // Legacy/manual entries can also use the original Dopant subsection.
        const description = String(d.description || '');
        const nominalElement = description.match(/^Nominal dopant:[ \t]*(.+)$/mi)?.[1]?.trim();
        const nominalValue = description.match(/^Nominal doping value:[ \t]*(.+)$/mi)?.[1]?.trim();
        const nominal = [nominalElement,nominalValue].filter(Boolean).join(' · ');
        const stored = (d.dopants || []).map(dopant=>{
            const values = [];
            if (finite(dopant.doping_level)) values.push(formatNumber(dopant.doping_level/1e6)+' cm⁻³');
            if (finite(dopant.atomic_fraction)) values.push(formatNumber(dopant.atomic_fraction*100)+' at.%');
            if (finite(dopant.mass_fraction)) values.push(formatNumber(dopant.mass_fraction*100)+' wt.%');
            return [dopant.element,...values].filter(Boolean).join(' · ');
        }).filter(Boolean).join('; ');
        return {name,material:material || 'Not specified',thickness,nominal,stored,missing:false};
    }
    async function loadLayers(base,id,getArchives=archives) {
        const [stack] = await getArchives(base,[id],{m_def:'*',layers:'*'});
        if (!stack) throw Error('Stack not accessible');
        const layers = stack.data.layers || [];
        const ids = [...new Set(layers.map(refId).filter(Boolean))];
        const entries = new Map();
        for(let i=0;i<ids.length;i+=100) {
            for(const e of await getArchives(base,ids.slice(i,i+100),{
                m_def:'*',name:'*',lab_id:'*',geometry:{height:'*'},
                components:{name:'*',pure_substance:{name:'*',molecular_formula:'*'}},
                description:'*',dopants:'*'
            })) entries.set(e.entry_id,e);
        }
        return layers.map(link=>{
            const entry = entries.get(refId(link));
            return {...layerSummary(link,entry),entry};
        });
    }
    function lineage(life, id) {
        const physical = [...life.ancestry(id)];
        const all = new Set(physical);
        // The substrate field is an explicit material-origin link, not proof
        // of a physical cut/growth transition. Do not import siblings.
        for (const a of physical) {
            const substrate = refId(life.byId.get(a)?.data.substrate);
            if (substrate) all.add(substrate);
        }
        return [...all].map(a => ({id:a, entry:life.byId.get(a), physical:physical.includes(a),
            scope:a===id?'Current sample':life.byId.get(a)?.data.m_def?.endsWith('.SubstrateMbe')?'Original substrate':'Historical sample'}));
    }
    function methodOf(value) {
        const s = String(value || '').toLowerCase();
        if (/afm|atomic.?force/.test(s)) return 'AFM';
        if (/xrd|x.?ray.?diffraction/.test(s)) return 'XRD';
        if (/rheed/.test(s)) return 'RHEED';
        if (/reflectan|reflectometr/.test(s)) return 'Reflectometry';
        if (/pyrometr/.test(s)) return 'Pyrometry';
        if (/hall/.test(s)) return 'Hall';
        if (/xps|photoelectron/.test(s)) return 'XPS';
        if (/light.?microscop/.test(s)) return 'Light microscopy';
        return null;
    }
    function relation(life, selected, stage, date) {
        if (stage.id === selected) return stage.scope;
        return stage.scope + (stage.physical && life.historyApplies(selected,stage.id,date) ?
            '' : ' · timing not verified');
    }
    function matchMeasurement(life, selected, stages, data) {
        const ids = new Set((data.samples || []).map(refId).filter(Boolean));
        return stages.filter(s => ids.has(s.id)).map(s => ({
            stage:s.id, scope:relation(life, selected, s, dateOf(data))
        }));
    }
    function positionOf(run, sample) {
        const name = nameOf(sample);
        return ['A','B','C','D','E'].find(p => name === run+'_'+p) || null;
    }
    function experimentLinks(life, id, stages) {
        const stageIds = new Set(stages.map(s=>s.id));
        const links = [];
        for (const exp of life.experiments || []) {
            const outputs = (exp.data.samples || []).map(refId).filter(Boolean);
            const matching = outputs.filter(a=>stageIds.has(a));
            if (!matching.length) continue;
            const run = exp.data.lab_id || nameOf(exp);
            const growth = refId(exp.data.growth_run_logfiles);
            const holder = refId(exp.data.substrate_holder);
            const holderData = life.byHolder?.get(holder);
            const holderName = holderData?.lab_id || holderData?.name || exp.data.substrate_holder?.lab_id || exp.data.substrate_holder?.name;
            const positions = matching.map(stage => ({stage,position:positionOf(run,life.byId.get(stage))}));
            const context = {holder,holderName,positions};
            const runScope = 'Run '+run+(holderName?' · Holder '+holderName:'')+' · shared run data';
            const center = outputs.filter(a=>positionOf(run,life.byId.get(a))==='A');
            const centerStage = center.length===1 ? center[0] : null;
            if (growth) links.push({id:growth,method:'Growth',scope:runScope,run,stage:matching.includes(id)?id:matching[0],
                ...context,centerStage,centerInLineage:stageIds.has(centerStage)});
            else links.push({id:exp.entry_id,method:'Growth',scope:'Experiment '+run+' · no linked logfile',run,stage:matching.includes(id)?id:matching[0],manual:true});
            for (const [key, refs] of Object.entries(exp.data.characterization || {})) {
                const method = {afm:'AFM',hall:'Hall',xrd:'XRD',light_microscopy:'Light microscopy'}[key];
                if (!method || !Array.isArray(refs)) continue;
                for (const r of refs) {
                    const target = refId(r);
                    if (!target) continue;
                    const sampleId = r.sample_id;
                    const named = sampleId && outputs.filter(a=>nameOf(life.byId.get(a))===sampleId);
                    if (sampleId && named.length!==1) continue;
                    const assigned = sampleId ? named[0] : null;
                    if (assigned && !stageIds.has(assigned)) continue;
                    links.push({id:target,method,stage:assigned,run,scope:assigned?
                        relation(life,id,stages.find(s=>s.id===assigned), dateOf(exp.data)):
                        'Run '+run+' · sample assignment unverified'});
                }
            }
        }
        return links;
    }
    function reflectometryLink(growth, measurement) {
        const target = refId(measurement);
        if (!target && !measurement.laser_reflectance_intensity?.value) return null;
        return {...growth,id:target||growth.id,method:'Reflectometry',
            stage:growth.centerInLineage?growth.centerStage:null,inline:!target,
            scope:'Run '+growth.run+' · centre A'+(growth.centerInLineage?
                ' · sample lineage':' · run context only, not this sample')};
    }
    function uniqueLinks(links) {
        const map = new Map();
        for (const x of links) {
            const key = x.method+':'+x.id;
            const previous = map.get(key);
            if (!previous || (!previous.stage && x.stage)) map.set(key,{...x,stageIds:x.stage?[x.stage]:[]});
            else if (previous.stage && x.stage && !previous.stageIds.includes(x.stage)) {
                previous.stageIds.push(x.stage);
                previous.scope+=' / '+x.scope;
            }
        }
        return [...map.values()];
    }
    async function pages(base,path,query,required,fetcher=root.fetch.bind(root)) {
        let cursor, result=[];
        const seen=new Set();
        for (let p=0;p<1000;p++) {
            const response=await fetcher(base+path,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({owner:'visible',query,required,pagination:{page_size:100,...(cursor?{page_after_value:cursor}:{})}})});
            if (!response.ok) throw Error(path+' HTTP '+response.status);
            const body=await response.json();
            if (!Array.isArray(body.data)) throw Error('Incomplete NOMAD response');
            result.push(...body.data);
            cursor=body.pagination?.next_page_after_value;
            if (!cursor) return result;
            if (seen.has(cursor)) throw Error('Pagination stalled');
            seen.add(cursor);
        }
        throw Error('Pagination incomplete');
    }
    const metadata={entry_name:'*',upload_id:'*',mainfile:'*'};
    async function archives(base,ids,data) {
        if (!ids.length) return [];
        const rows=await pages(base,'/entries/archive/query',{entry_id:{any:ids}},{metadata,data});
        return rows.map(r=>({entry_id:r.entry_id,upload_id:r.upload_id||r.archive?.metadata?.upload_id,
            entry_name:r.archive?.metadata?.entry_name, mainfile:r.archive?.metadata?.mainfile,data:r.archive?.data||{}}));
    }
    async function discover(base,life,id) {
        const stages=lineage(life,id), issues=[];
        const selectedIds=new Set(stages.map(s=>s.id));
        const experiments=(life.experiments||[]).filter(e=>(e.data.samples||[]).some(r=>selectedIds.has(refId(r))));
        let details=[];
        try {
            details=await archives(base,experiments.map(e=>e.entry_id),{m_def:'*',lab_id:'*',datetime:'*',samples:'*',
                growth_run_logfiles:{reference:'*'},substrate_holder:{reference:'*',name:'*',lab_id:'*'},characterization:{
                    afm:{reference:'*'},hall:{reference:'*'},xrd:{reference:'*',sample_id:'*'},light_microscopy:{reference:'*'}}});
        } catch(e) { issues.push('Experiment details unavailable: '+e.message); }
        const expanded=new Map(details.map(e=>[e.entry_id,e]));
        const links=experimentLinks({...life,experiments:experiments.map(e=>expanded.get(e.entry_id)||e)},id,stages);
        // Search only entries referencing the selected physical lineage.
        try {
            const entries=await pages(base,'/entries/query',{'entry_references.target_entry_id':{any:stages.map(s=>s.id)}},
                {include:['entry_id','entry_type','entry_name','upload_id']});
            const candidates=entries.filter(e=>methodOf(e.entry_type));
            for (let i=0;i<candidates.length;i+=100) {
                const chunk=candidates.slice(i,i+100);
                const info=await archives(base,chunk.map(e=>e.entry_id),{m_def:'*',samples:'*',datetime:'*',start_time:'*',name:'*'});
                for (const e of info) {
                    const method=methodOf(e.data.m_def)||methodOf(chunk.find(x=>x.entry_id===e.entry_id)?.entry_type);
                    if (!method) continue;
                    for (const match of matchMeasurement(life,id,stages,e.data))
                        links.push({id:e.entry_id,method,...match});
                }
            }
        } catch(e) { issues.push('Measurement discovery incomplete: '+e.message); }
        // Run-wide in-situ references are read separately; no large arrays.
        for (const growth of links.filter(x=>x.method==='Growth'&&!x.manual)) {
            try {
                const [e]=await archives(base,[growth.id],{m_def:'*',shutters:{name:'*'},steps:{in_situ_characterization:{
                    rheed:{reference:'*'},laser_reflectance:{reference:'*',laser_reflectance_intensity:{value:'*',time:'*'}},pyrometry:{method:'*'}}}});
                if (!e) { issues.push('Growth logfile unavailable: '+growth.run); continue; }
                if ((e.data.shutters||[]).length) links.push({...growth,method:'Shutters'});
                for (const step of e.data.steps||[]) {
                    const c=step.in_situ_characterization||{};
                    for (const [field,method] of [['rheed','RHEED'],['laser_reflectance','Reflectometry']]) {
                        for (const r of c[field]||[]) {
                            const target=refId(r);
                            if (method==='Reflectometry') {
                                const lr=reflectometryLink(growth,r);
                                if(lr) links.push(lr);
                            } else if (target) links.push({...growth,id:target,method});
                        }
                    }
                    if ((c.pyrometry||[]).length) links.push({...growth,method:'Pyrometry'});
                }
            } catch(e) { issues.push('In-situ index incomplete: '+e.message); }
        }
        return {stages,links:uniqueLinks(links),issues};
    }
    async function history(base,life,id) {
        const api=root.PdiSampleLifecycle;
        const cuts=(life.cuts||[]).map(e=>({...e,type:'sample_cut'}));
        const rest=await Promise.all(Object.entries(processTypes).map(async ([type,schema])=>
            (await api.query(base,schema,api.treatmentFields,false)).map(e=>({...e,type}))));
        const index=api.indexTreatments([...cuts,...rest.flat()]);
        const rows=api.treatmentsForSample(index,life,id,e=>dateOf(e.data));
        const output=rows.map(e=>({...e,label:labels[e.type]}));
        const seen=new Set(rows.map(e=>e.entry_id));
        for(const stage of lineage(life,id).filter(s=>!s.physical)) {
            for(const e of index.get(stage.id)||[]) if(!seen.has(e.entry_id)) {
                seen.add(e.entry_id);output.push({...e,label:labels[e.type]+' · substrate reference (timing unverified)'});
            }
        }
        const stages=new Set(lineage(life,id).map(s=>s.id));
        for(const exp of life.experiments||[]) {
            if((exp.data.samples||[]).some(r=>stages.has(refId(r)))) {
                output.push({...exp,label:'MBE growth experiment'});
            }
        }
        return output.sort((a,b)=>dateOf(a.data).localeCompare(dateOf(b.data)));
    }
    function renderLayerTable(layers,node,linkFor) {
        const wrapper=node('div',null,'layer-table-wrap');
        const table=node('table',null,'layer-table');
        const head=node('thead'), headings=node('tr'), body=node('tbody');
        for(const label of ['Layer ID','Material','Nominal thickness','Nominal doping']) {
            const th=node('th',label);
            th.scope='col';
            headings.append(th);
        }
        head.append(headings);
        for(const layer of layers) {
            const row=node('tr'), name=node('td');
            if(layer.entry?.upload_id && layer.entry?.entry_id) {
                const link=linkFor(layer.entry);
                link.textContent=layer.name;
                name.append(link);
            } else name.textContent=layer.name;
            row.append(name);
            if(layer.missing) {
                const unavailable=node('td','Layer archive unavailable');
                unavailable.colSpan=3;
                row.append(unavailable);
            } else {
                const doping=node('td',layer.nominal || 'Not specified');
                if(layer.stored) doping.append(node('div','Stored: '+layer.stored,'layer-stored'));
                row.append(node('td',layer.material),node('td',layer.thickness),doping);
            }
            body.append(row);
        }
        table.append(head,body);
        wrapper.append(table);
        return wrapper;
    }
    function closeDossierPanel(active,method) {
        const details=active.get(method);
        if(!details) return;
        active.delete(method);
        if(root?.Plotly) for(const plot of details.querySelectorAll('.dossier-plot')) {
            if(plot._fullLayout) root.Plotly.purge(plot);
        }
        details.remove();
    }
    function openDossierPanel(active,content,node,method,renderPanel) {
        if(active.has(method)){active.get(method).open=true;return;}
        const details=node('details',null,'dossier-panel');details.open=true;
        const heading=node('summary',method);
        const close=node('button','×','dossier-close');
        close.type='button';
        close.title='Close '+method;
        close.setAttribute('aria-label','Close '+method);
        close.onclick=event=>{
            event.preventDefault();
            event.stopPropagation();
            closeDossierPanel(active,method);
        };
        heading.append(close);
        const panel=node('div',null,'dossier-panel-body');
        details.append(heading,panel);content.append(details);active.set(method,details);
        const loadingText=node('p','Loading…');panel.append(loadingText);
        renderPanel(method,panel).catch(e=>panel.append(node('p','Could not load '+method+': '+e.message))).finally(()=>loadingText.remove());
    }
    function mount({life,id,base,host}) {
        const doc=host.ownerDocument, selected=life.byId.get(id), active=new Map(), alive=()=>host.isConnected&&host.dataset.sample===id;
        host.dataset.sample=id;
        host.replaceChildren();
        const node=(tag,text,cls)=>{const e=doc.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
        const heading=node('h2',nameOf(selected));host.append(heading);
        const status=node('p','Discovering linked measurements…');status.setAttribute('role','status');host.append(status);
        const layout=node('div',null,'dossier-layout'), menu=node('aside',null,'dossier-menu'), content=node('div',null,'dossier-content');
        layout.append(menu,content);host.append(layout);
        const scope=node('select');for (const [v,t] of [['all','Full sample history'],['current','Current sample only'],['substrate','Original substrate only']]){const o=node('option',t);o.value=v;scope.append(o);}
        scope.setAttribute('aria-label','Data scope');menu.append(scope);
        let catalog={stages:lineage(life,id),links:[],issues:[]}, loading=true;
        const baseUrl=base.replace(/\/api\/v1$/,'');
        const urlFor=e=>baseUrl+'/gui/user/uploads/upload/id/'+encodeURIComponent(e.upload_id)+'/entry/id/'+encodeURIComponent(e.entry_id);
        const linkFor=e=>{if(!e.upload_id||!e.entry_id)return node('span','Entry link unavailable');const a=node('a','Open NOMAD entry ↗');a.href=urlFor(e);a.target='_blank';a.rel='noopener';return a;};
        const scoped=()=>catalog.links.filter(x=>scope.value==='all'||(scope.value==='current'?x.stageIds.includes(id):catalog.stages.some(s=>x.stageIds.includes(s.id)&&s.scope==='Original substrate')));
        const summary=method=>['Overview','Layer structure','Process history'].includes(method);
        async function plotLibrary() {
            if(root.Plotly) return root.Plotly;
            if(!root.pdiPlotlyPromise) root.pdiPlotlyPromise=new Promise((resolve,reject)=>{
                const script=doc.createElement('script');script.src='static/plotly.min.js';script.onload=()=>root.Plotly?resolve(root.Plotly):reject(Error('Plotly unavailable'));script.onerror=()=>reject(Error('Plotly unavailable'));doc.head.append(script);
            }).catch(e=>{delete root.pdiPlotlyPromise;throw e;});
            return root.pdiPlotlyPromise;
        }
        async function showFigures(card,figures) {
            for(const f of figures||[]) {
                if(!f.figure||!Array.isArray(f.figure.data)) continue;
                card.append(node('h4',f.label||'Figure'));
                const target=node('div',null,'dossier-plot');card.append(target);
                const plotly=await plotLibrary();
                if(target.isConnected) await plotly.newPlot(target,f.figure.data,f.figure.layout||{}, {responsive:true,displaylogo:false});
            }
        }
        async function renderPanel(method,panel) {
            if(method==='Overview') {
                for(const stage of catalog.stages) {
                    const p=node('div',stage.scope+' · '+nameOf(stage.entry),'dossier-dataset');
                    if(stage.entry)p.append(node('br'),linkFor(stage.entry));panel.append(p);
                }return;
            }
            if(method==='Layer structure') {
                const layers=await loadLayers(base,id);
                if(layers.length) panel.append(renderLayerTable(layers,node,linkFor));
                else panel.append(node('p','No layer references available.'));
                return;
            }
            if(method==='Process history') {
                panel.append(node('p','Full verified process history (independent of measurement scope).'));
                const rows=await history(base,life,id);
                for(const e of rows){const p=node('div',e.label+' · '+nameOf(e)+' · '+(dateOf(e.data)||'Undated'),'dossier-dataset');p.append(node('br'),linkFor(e));panel.append(p);}
                if(!rows.length) panel.append(node('p','No verified processing steps found.'));
                return;
            }
            const links=scoped().filter(x=>x.method===method);
            for(const item of links) {
                if(!panel.isConnected)return;
                const card=node('article',null,'dossier-dataset');panel.append(card);
                card.append(node('p',item.scope+(item.stageIds.length?' · '+item.stageIds.map(a=>nameOf(life.byId.get(a))).join(', '):''),'dossier-scope'));
                try {
                    const fields={m_def:'*',name:'*',lab_id:'*',datetime:'*',figures:'*'};
                    if(method==='AFM')fields.results={image:'*',crop_image:'*',roughness:'*',scale:'*',surface_features:'*'};
                    const [e]=await archives(base,[item.id],fields);
                    if(!e)throw Error('Entry inaccessible');
                    card.append(node('h3',nameOf(e)),linkFor(e));
                    if(method==='AFM')for(const r of e.data.results||[]) {
                        const file=r.image||r.crop_image;
                        if(file&&e.upload_id&& !file.startsWith('/')&&!file.split('/').includes('..')) {
                            const img=node('img');img.loading='lazy';img.alt='AFM surface image';
                            img.src=base+'/uploads/'+encodeURIComponent(e.upload_id)+'/raw/'+file.split('/').map(encodeURIComponent).join('/');
                            card.append(img);
                        }
                        const parts=[];if(r.roughness!=null)parts.push('RMS roughness: '+r.roughness+' pm');if(r.scale!=null)parts.push('Scale: '+r.scale+' nm');if(r.surface_features)parts.push(r.surface_features);
                        if(parts.length)card.append(node('p',parts.join(' · ')));
                    }
                    let figures=e.data.figures||[];
                    if(method==='Shutters')figures=figures.filter(f=>/shutter/i.test(f.label||''));
                    if(method==='Pyrometry')figures=figures.filter(f=>/temperat/i.test(f.label||''));
                    if(method==='Growth')figures=figures.filter(f=>!/shutter|reflect/i.test(f.label||''));
                    if(method==='Reflectometry'&&item.inline)figures=figures.filter(f=>/reflect|laser/i.test(f.label||''));
                    await showFigures(card,figures);
                    if(!figures.length&&!(method==='AFM'&&(e.data.results||[]).some(r=>r.image||r.crop_image)))card.append(node('p','No ready-to-display figure in this archive. Open the original NOMAD entry for raw/HDF5 or plugin-specific data.'));
                }catch(e){card.append(node('p','Could not load data: '+e.message));}
            }
        }
        function open(method) {
            openDossierPanel(active,content,node,method,renderPanel);
        }
        function renderMenu() {
            for(const b of [...menu.querySelectorAll('button')])b.remove();
            const data=scoped();
            for(const method of METHODS){
                const count=data.filter(x=>x.method===method).length, b=node('button',method+(summary(method)?'':' · '+(loading?'…':count)));
                b.disabled=!summary(method)&&(loading||!count);
                b.title=!summary(method)&&!count?(loading?'Checking references':'No confirmed dataset in this scope; check discovery status'):method;
                b.onclick=()=>open(method);menu.append(b);
            }
        }
        scope.onchange=()=>{for(const method of active.keys())if(!summary(method))closeDossierPanel(active,method);renderMenu();};
        renderMenu();open('Overview');
        discover(base,life,id).then(data=>{if(!alive())return;catalog=data;loading=false;status.textContent=data.issues.length?data.issues.join(' · '):'Linked data discovered. Select one or more methods.';renderMenu();}).catch(e=>{if(alive()){loading=false;status.textContent=e.message;renderMenu();}});
    }
    return {growthGroups,layerSummary,loadLayers,renderLayerTable,openDossierPanel,closeDossierPanel,positionOf,reflectometryLink,lineage,relation,matchMeasurement,experimentLinks,uniqueLinks,methodOf,pages,discover,mount};
});
