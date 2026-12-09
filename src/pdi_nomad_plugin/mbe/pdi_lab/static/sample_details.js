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
    const sampleIdentityFields={m_def:'*',name:'*',lab_id:'*',datetime:'*',parent_sample:'*',substrate:'*'};
    const experimentFields={m_def:'*',lab_id:'*',datetime:'*',samples:'*',
        growth_run_logfiles:{reference:'*'},substrate_holder:{reference:'*',name:'*',lab_id:'*'},
        characterization:{afm:{reference:'*'},hall:{reference:'*'},
            xrd:{reference:'*',sample_id:'*'},light_microscopy:{reference:'*'}}};
    const cutFields={m_def:'*',name:'*',lab_id:'*',datetime:'*',parent_sample:'*',children_samples:'*'};
    const idsOf=refs=>[...new Set((refs||[]).map(refId).filter(Boolean))];
    const uniqueIds=ids=>[...new Set(ids.filter(Boolean))];
    const shortType=schema=>schema.split('.').pop();
    function memo(cache,key,load,limit=Infinity) {
        if(cache.has(key)) return cache.get(key);
        const request=Promise.resolve().then(load).catch(error=>{
            if(cache.get(key)===request) cache.delete(key);
            throw error;
        });
        cache.set(key,request);
        while(cache.size>limit) cache.delete(cache.keys().next().value);
        return request;
    }
    function createCatalog(base, api=root.PdiSampleLifecycle, getArchives=archives, getPages=pages) {
        // Cache only within this page/refresh generation; never hide newly uploaded data after Refresh.
        const cache=new Map(), panels=new Map(), datasets=new Map();
        function reader(fields) {
            const entries=new Map();
            return async ids=>{
                ids=uniqueIds(ids);
                const missing=ids.filter(id=>!entries.has(id));
                for(let offset=0;offset<missing.length;offset+=100) {
                    const chunk=missing.slice(offset,offset+100);
                    const batch=Promise.resolve().then(()=>getArchives(base,chunk,fields))
                        .then(rows=>new Map(rows.map(e=>[e.entry_id,e])));
                    for(const id of chunk) {
                        const promise=batch.then(rows=>rows.get(id)).catch(error=>{
                            entries.delete(id);throw error;
                        });
                        entries.set(id,promise);
                    }
                }
                return (await Promise.all(ids.map(id=>entries.get(id)))).filter(Boolean);
            };
        }
        const readSamples=reader(sampleIdentityFields), readExperiments=reader(experimentFields);
        const readCuts=reader(cutFields), readHolders=reader({m_def:'*',positions:'*',lab_id:'*',name:'*'});
        async function related(ids,types) {
            ids=uniqueIds(ids).sort();
            if(!ids.length)return [];
            const names=types.map(shortType).sort();
            const key='related:'+JSON.stringify([ids,names]);
            return memo(cache,key,async()=>{
                const result=[];
                for(let i=0;i<ids.length;i+=100) {
                    result.push(...await getPages(base,'/entries/query',{and:[
                        {'entry_references.target_entry_id':{any:ids.slice(i,i+100)}},
                        {entry_type:{any:names}}
                    ]},{include:['entry_id','entry_type']}));
                }
                return [...new Map(result.map(e=>[e.entry_id,e])).values()];
            });
        }
        const ofType=(rows,schema)=>rows.filter(e=>e.entry_type===shortType(schema)).map(e=>e.entry_id);
        const runs=()=>memo(cache,'runs',async()=>{
            // Only run IDs and experiment identities, not substrate/holder archives.
            const rows=await api.query(base,api.EXP,{m_def:'*',lab_id:'*'});
            const groups=new Map();
            for(const e of rows) if(e.data.lab_id) {
                if(!groups.has(e.data.lab_id)) groups.set(e.data.lab_id,[]);
                groups.get(e.data.lab_id).push(e.entry_id);
            }
            return [...groups].sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}))
                .map(([run,experimentIds])=>({run,experimentIds}));
        });
        const runSamples=run=>memo(cache,'run:'+run,async()=>{
            const group=(await runs()).find(g=>g.run===run);
            if(!group)return [];
            const experiments=await readExperiments(group.experimentIds);
            const direct=new Set(experiments.flatMap(e=>idsOf(e.data.samples)));
            const known=new Map(), seen=new Set(), pending=[...direct];
            // Find cut/parent descendants of this run, stopping at subsequent direct growth outputs.
            while(pending.length) {
                const frontier=uniqueIds(pending.splice(0)).filter(id=>!seen.has(id));
                if(!frontier.length)break;
                for(const id of frontier)seen.add(id);
                const [samples,refs]=await Promise.all([
                    readSamples(frontier),related(frontier,[api.STACK,api.CUT])
                ]);
                for(const e of samples)if(e.data.m_def===api.STACK)known.set(e.entry_id,e);
                const [possible,cuts]=await Promise.all([
                    readSamples(ofType(refs,api.STACK)),readCuts(ofType(refs,api.CUT))
                ]);
                const parents=new Set(frontier);
                const children=uniqueIds([
                    ...possible.filter(e=>parents.has(refId(e.data.parent_sample))).map(e=>e.entry_id),
                    ...cuts.filter(e=>parents.has(refId(e.data.parent_sample))).flatMap(e=>idsOf(e.data.children_samples))
                ]).filter(id=>!seen.has(id));
                if(!children.length)continue;
                const producers=await readExperiments(ofType(await related(children,[api.EXP]),api.EXP));
                const otherOutputs=new Set(producers.flatMap(e=>idsOf(e.data.samples)));
                pending.push(...children.filter(id=>direct.has(id)||!otherOutputs.has(id)));
            }
            return [...known.values()].map(e=>({id:e.entry_id,name:nameOf(e)}))
                .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
        });
        const sampleLife=id=>memo(cache,'life:'+id,async()=>{
            const samples=new Map(), experiments=new Map(), cuts=new Map(), holders=new Map();
            const seen=new Set(), pending=[id];
            const add=(map,rows)=>rows.forEach(e=>map.set(e.entry_id,e));
            while(pending.length) {
                const frontier=uniqueIds(pending.splice(0)).filter(key=>!seen.has(key));
                if(!frontier.length)break;
                for(const key of frontier)seen.add(key);
                const targets=new Set(frontier);
                const [entries,refs]=await Promise.all([
                    readSamples(frontier),related(frontier,[api.EXP,api.CUT])
                ]);
                add(samples,entries);
                const [ex,cs]=await Promise.all([
                    readExperiments(ofType(refs,api.EXP)),readCuts(ofType(refs,api.CUT))
                ]);
                const producers=ex.filter(e=>idsOf(e.data.samples).some(key=>targets.has(key)));
                const relevantCuts=cs.filter(e=>targets.has(refId(e.data.parent_sample))||
                    idsOf(e.data.children_samples).some(key=>targets.has(key)));
                add(experiments,producers);add(cuts,relevantCuts);
                // Only minimal identities of siblings are needed to identify the centre A.
                // Their provenance and measurements are never traversed.
                const [holderRows,context]=await Promise.all([
                    readHolders(producers.map(e=>refId(e.data.substrate_holder))),
                    readSamples([...producers.flatMap(e=>idsOf(e.data.samples)),
                        ...entries.map(e=>refId(e.data.substrate))])
                ]);
                add(holders,holderRows);add(samples,context);
                const graph=api.build([...samples.values()],[...experiments.values()],
                    [...holders.values()],[...cuts.values()]);
                // Expand only physical parents of the selected chain.
                pending.push(...[...graph.ancestry(id)].filter(key=>!seen.has(key)));
            }
            if(!samples.has(id))throw Error('Selected sample archive unavailable');
            return {samples:[...samples.values()],experiments:[...experiments.values()],
                cuts:[...cuts.values()],detailsLoaded:true,
                ...api.build([...samples.values()],[...experiments.values()],[...holders.values()],[...cuts.values()])};
        });
        return {runs,runSamples,sampleLife,
            panel:(key,load)=>memo(panels,key,load,48),
            dataset:(key,load)=>memo(datasets,key,load,12)};
    }
    async function discover(base,life,id) {
        const stages=lineage(life,id), issues=[];
        const selectedIds=new Set(stages.map(s=>s.id));
        const experiments=(life.experiments||[]).filter(e=>(e.data.samples||[]).some(r=>selectedIds.has(refId(r))));
        let details=life.detailsLoaded?experiments:[];
        try {
            if(!life.detailsLoaded)details=await archives(base,experiments.map(e=>e.entry_id),experimentFields);
        } catch(e) { issues.push('Experiment details unavailable: '+e.message); }
        const expanded=new Map(details.map(e=>[e.entry_id,e]));
        const links=experimentLinks({...life,experiments:experiments.map(e=>expanded.get(e.entry_id)||e)},id,stages);
        // Find existing measurement references and run data concurrently.
        const growthLinks=links.filter(x=>x.method==='Growth'&&!x.manual);
        await Promise.all([
            (async()=>{
                try {
                    const entries=await pages(base,'/entries/query',{'entry_references.target_entry_id':{any:stages.map(s=>s.id)}},
                        {include:['entry_id','entry_type','entry_name','upload_id']});
                    const candidates=entries.filter(e=>
                        methodOf(e.entry_type) ||
                        /(?:^|[_\s-])hall(?:[_\s.-]|$)/i.test(e.entry_name||''));
                    for (let i=0;i<candidates.length;i+=100) {
                        const chunk=candidates.slice(i,i+100);
                        const info=await archives(base,chunk.map(e=>e.entry_id),{m_def:'*',samples:'*',datetime:'*',start_time:'*',name:'*'});
                        for (const e of info) {
                            const metadata=chunk.find(x=>x.entry_id===e.entry_id);
                            const method=methodOf(e.data.m_def)||
                                methodOf(metadata?.entry_type)||
                                (/(?:^|[_\s-])hall(?:[_\s.-]|$)/i.test(metadata?.entry_name||'')?'Hall':null);
                            if (!method) continue;
                            for (const match of matchMeasurement(life,id,stages,e.data))
                                links.push({id:e.entry_id,method,...match});
                        }
                    }
                } catch(e) { issues.push('Measurement discovery incomplete: '+e.message); }
            })(),
            (async()=>{
                try {
                    const data=await archives(base,uniqueIds(growthLinks.map(x=>x.id)),{m_def:'*',shutters:{name:'*'},steps:{in_situ_characterization:{
                        rheed:{reference:'*'},laser_reflectance:{reference:'*',laser_reflectance_intensity:{value:'*',time:'*'}},pyrometry:{method:'*'}}}});
                    const byId=new Map(data.map(e=>[e.entry_id,e]));
                    for (const growth of growthLinks) {
                        const e=byId.get(growth.id);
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
                    }
                } catch(e) { issues.push('In-situ index incomplete: '+e.message); }
            })()
        ]);
        return {stages,links:uniqueLinks(links),issues};
    }
    async function history(base,life,id,api=root.PdiSampleLifecycle,getPages=pages,getArchives=archives) {
        const cuts=(life.cuts||[]).map(e=>({...e,type:'sample_cut'}));
        const ids=lineage(life,id).map(s=>s.id);
        const rest=await Promise.all(Object.entries(processTypes).map(async ([type,schema])=>{
            const candidates=await getPages(base,'/entries/query',{and:[
                {'section_defs.definition_qualified_name':schema},
                {'entry_references.target_entry_id':{any:ids}}
            ]},{include:['entry_id']});
            const rows=await getArchives(base,uniqueIds(candidates.map(e=>e.entry_id)),api.treatmentFields);
            return rows.map(e=>({...e,type}));
        }));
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
    function rsmKind(f) {
        const l=f.figure?.layout||{};
        const title=v=>typeof v==='string'?v:v?.text||'';
        const clean=v=>String(v||'').toLowerCase().replace(/<[^>]*>/g,'')
            .replace(/ω/g,'omega').replace(/θ/g,'theta').replace(/\\/g,'')
            .replace(/[{}_ $]/g,'').replace(/\s+/g,'');
        const x=clean(title(l.xaxis?.title)), y=clean(title(l.yaxis?.title));
        const label=clean(f.label+' '+title(l.title));
        const map=f.figure?.data?.some(t=>['heatmap','heatmapgl','contour','histogram2d','histogram2dcontour'].includes(t.type));
        const rsm=/rsm|reciprocalspacemap/.test(label);
        const qaxis=v=>/^q(?:[xyz]|parallel|par|perp|∥|⊥|\|\||parallelto)/.test(v);
        if((rsm||map)&&/q-?vectors?/.test(label)||qaxis(x)&&qaxis(y))return 'reciprocal';
        const angularAxes=/omega/.test(x)&&/2theta|theta2/.test(y)||/omega/.test(y)&&/2theta|theta2/.test(x);
        if(angularAxes||(rsm||map)&&/omega/.test(label)&&/2theta|theta2/.test(label))return 'angular';
        return '';
    }
    // Pair only figures from the same measurement, never from adjacent entries.
    function xrdFigureRows(figures) {
        const axisText=axis=>typeof axis?.title==='string'?axis.title:axis?.title?.text||'';
        const clean=value=>String(value||'').toLowerCase().replace(/<[^>]*>/g,'')
            .replace(/ω/g,'omega').replace(/θ/g,'theta').replace(/\\/g,'')
            .replace(/[{}_ $]/g,'').replace(/\s+/g,'');
        const scalePattern=/\(?\b(?:linear|logarithmic|log)\s*(?:scale)?\b\)?/gi;
        const rows=[], pending=[];
        for(const f of figures||[]) {
            if(!Array.isArray(f.figure?.data))continue;
            const l=f.figure.layout||{}, title=typeof l.title==='string'?l.title:l.title?.text||'';
            const label=f.label||title, xAxis=clean(axisText(l.xaxis));
            const map=f.figure.data.some(t=>['heatmap','heatmapgl','contour','histogram2d','histogram2dcontour'].includes(t.type));
            const rsm=rsmKind(f);
            let kind='', key='', side=0;
            if(rsm) {
                kind='rsm';key='map';side=rsm==='angular'?0:1;
            } else if(!map) {
                const scale=/\blog(?:arithmic)?\b/i.test(label+' '+title)||l.yaxis?.type==='log' ? 'log':
                    /\blinear\b/i.test(label+' '+title)||l.yaxis?.type==='linear'?'linear':'';
                if(scale) {
                    kind='scan';key=clean(label.replace(scalePattern,''))+'|'+xAxis;
                    side=scale==='log'?1:0;
                }
            }
            const match=kind&&pending.find(p=>p.kind===kind&&p.key===key&&p.side!==side);
            if(match) {
                match.row.splice(side===0?0:1,0,f);
                pending.splice(pending.indexOf(match),1);
            } else {
                const row=[f];rows.push(row);
                if(kind)pending.push({kind,key,side,row});
            }
        }
        return rows;
    }
    function xrdLayout(original={}) {
        const layout={...original,autosize:true,height:Math.max(330,Math.min(460,original.height||420))};
        delete layout.width;
        return layout;
    }
    // Keep an equal physical scale, but shrink the axis domain instead of
    // extending the measured range. Anchor it to the adjacent colorbar.
    function compactMapLayout(original={}) {
        const layout=xrdLayout(original);
        const x={...layout.xaxis,domain:[0,1],constrain:'domain',constraintoward:'right',
            automargin:true,showgrid:false,zeroline:false};
        const y={...layout.yaxis,domain:[0,1],constrain:'domain',constraintoward:'middle',
            scaleanchor:'x',scaleratio:1,automargin:true,showgrid:false,zeroline:false};
        delete x.scaleanchor;delete x.scaleratio;
        layout.xaxis=x;layout.yaxis=y;
        layout.margin={l:70,r:97,t:50,b:60};
        layout.height=460;
        for(const key of Object.keys(layout)) {
            if(/^coloraxis\d*$/.test(key))layout[key]={...layout[key],colorbar:compactColorbar(layout[key].colorbar)};
        }
        return layout;
    }
    function compactColorbar(original={}) {
        return {...original,xref:'paper',x:1.025,xanchor:'left',xpad:2,
            yref:'paper',y:0.5,yanchor:'middle',len:0.9,lenmode:'fraction',
            thickness:18,thicknessmode:'pixels'};
    }
    function compactMapTraces(traces) {
        return traces.map(t=>{
            const result={...t};
            if(t.colorbar||(!t.coloraxis&&['heatmap','heatmapgl','contour','histogram2d','histogram2dcontour'].includes(t.type)))
                result.colorbar=compactColorbar(t.colorbar);
            if(t.marker&&(t.marker.colorbar||t.marker.showscale))
                result.marker={...t.marker,colorbar:compactColorbar(t.marker.colorbar)};
            return result;
        });
    }
    function rawImageUrl(base,entry,file) {
        if(typeof file!=='string'||!entry.upload_id||file.includes('\\')||
            file.split('/').some(part=>!part||part==='.'||part==='..'))return null;
        return base+'/uploads/'+encodeURIComponent(entry.upload_id)+'/raw/'+
            file.split('/').map(encodeURIComponent).join('/')+'?compress=false';
    }
    function afmPreviewFile(result) {
        const files=[result.image,result.crop_image].filter(file=>typeof file==='string'&&file);
        return files.find(file=>/\.(?:png|jpe?g|webp|gif|bmp)$/i.test(file))||null;
    }
    async function loadFltPreview(base,entry,file,fetcher=root.fetch.bind(root)) {
        const url=rawImageUrl(base,entry,file);
        if(!url)throw Error('Invalid FLT reference');
        const raw=await fetcher(url,{credentials:'same-origin'});
        if(!raw.ok)throw Error('Raw file HTTP '+raw.status);
        const blob=await raw.blob();
        if(blob.size>20*1024*1024)throw Error('FLT exceeds preview size limit');
        const response=await fetcher(base.replace(/\/api\/v1\/?$/,'')+'/dashboards/pdi-lab/afm-preview',{
            method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/octet-stream'},body:blob});
        if(!response.ok) {
            const error=await response.json().catch(()=>({}));
            throw Error(error.detail||'Preview HTTP '+response.status);
        }
        return response.json();
    }
    function afmPlot(preview) {
        const unit=preview.xy_unit?' ('+preview.xy_unit+')':'';
        const ztitle=preview.flattening?'Relative height':preview.name;
        const layout=compactMapLayout({
            xaxis:{title:'X'+unit,range:preview.scan_size?[0,preview.scan_size[0]]:undefined},
            yaxis:{title:'Y'+unit,range:preview.scan_size?[0,preview.scan_size[1]]:undefined}
        });
        layout.margin={l:65,r:100,t:20,b:55};
        return {
            data:compactMapTraces([{type:'heatmap',x:preview.x,y:preview.y,z:preview.z,colorscale:[
                    [0.00000,'#000000'],
                    [0.03125,'#000000'],
                    [0.06250,'#000000'],
                    [0.09375,'#000000'],
                    [0.12500,'#090000'],
                    [0.15625,'#130000'],
                    [0.18750,'#1b0000'],
                    [0.21875,'#220000'],
                    [0.25000,'#2b0000'],
                    [0.28125,'#350100'],
                    [0.31250,'#3f0000'],
                    [0.34375,'#480000'],
                    [0.37500,'#520000'],
                    [0.40625,'#5b0502'],
                    [0.43750,'#641300'],
                    [0.46875,'#6b2101'],
                    [0.50000,'#752f00'],
                    [0.53125,'#7f3e00'],
                    [0.56250,'#874a00'],
                    [0.59375,'#915901'],
                    [0.62500,'#9b6702'],
                    [0.65625,'#a27407'],
                    [0.68750,'#ad821f'],
                    [0.71875,'#b59139'],
                    [0.75000,'#bd9e52'],
                    [0.78125,'#c5ab69'],
                    [0.81250,'#d2bc87'],
                    [0.84375,'#dbcba0'],
                    [0.87500,'#e4d8b5'],
                    [0.90625,'#ece5cc'],
                    [0.93750,'#f5f2e9'],
                    [0.96875,'#fefefc'],
                    [1.00000,'#ffffff']
                ],
                colorbar:{title:{text:ztitle+(preview.z_unit?' ('+preview.z_unit+')':'')}}}]),
            layout
        };
    }

    const Hall = (() => {
        const q = 1.602176634e-19;
        const mean = a => a.reduce((s,v)=>s+v,0)/a.length;

        function vdp(a,b,ua,ub,cov=0) {
            if(!Number.isFinite(a)||!Number.isFinite(b)||a<=0||b<=0)
                return null;

            let lo=0, hi=Math.PI*Math.max(a,b)/Math.log(2);

            for(let i=0;i<100;i++){
                const m=(lo+hi)/2;
                if(Math.exp(-Math.PI*a/m)+Math.exp(-Math.PI*b/m)>1)
                    hi=m;
                else lo=m;
            }

            const rs=(lo+hi)/2;
            const f=rs*Math.log(2)/(Math.PI*(a+b)/2);
            const x=Math.exp(-Math.PI*a/rs);
            const y=Math.exp(-Math.PI*b/rs);
            const d=a*x+b*y;
            const da=rs*x/d, db=rs*y/d;

            const variance=da*da*ua*ua+db*db*ub*ub+2*da*db*cov;

            return {
                a,b,rs,f,
                g:Math.PI*f/Math.log(2),
                da,db,
                u:Number.isFinite(variance)&&variance>=0
                    ?Math.sqrt(variance):null
            };
        }

        function tcrit(df,confidence=.95){
            if(df<1)return NaN;

            function integral(end){
                const n=1024,h=end/n;
                let s=0;
                for(let i=0;i<=n;i++){
                    const w=i===0||i===n?1:i%2?4:2;
                    s+=w*Math.pow(Math.cos(i*h),df-1);
                }
                return s*h/3;
            }

            const norm=integral(Math.PI/2);
            let lo=0,hi=Math.PI/2;

            for(let i=0;i<45;i++){
                const m=(lo+hi)/2;
                if(integral(m)/norm<confidence)lo=m;
                else hi=m;
            }

            return Math.sqrt(df)*Math.tan((lo+hi)/2);
        }

        function fit(points,weighted=false,confidence=.95){
            const n=points.length,df=n-2;

            if(n<2||points.some(p=>
                !Number.isFinite(p.b)||
                !Number.isFinite(p.y)||
                (weighted&&!(p.u>0&&Number.isFinite(p.u)))
            ))return null;

            const w=points.map(p=>weighted?1/p.u**2:1);
            const sw=w.reduce((a,b)=>a+b,0);
            const mx=points.reduce((s,p,i)=>s+w[i]*p.b,0)/sw;
            const my=points.reduce((s,p,i)=>s+w[i]*p.y,0)/sw;

            const xx=points.reduce(
                (s,p,i)=>s+w[i]*(p.b-mx)**2,0
            );

            if(!(xx>0))return null;

            const slope=points.reduce(
                (s,p,i)=>s+w[i]*(p.b-mx)*(p.y-my),0
            )/xx;

            const intercept=my-slope*mx;
            const residuals=points.map(p=>p.y-intercept-slope*p.b);

            const rss=residuals.reduce((s,r,i)=>s+w[i]*r*r,0);
            const tss=points.reduce((s,p,i)=>s+w[i]*(p.y-my)**2,0);

            const variance=weighted?1:df>0?rss/df:NaN;
            const se=Math.sqrt(variance/xx);
            const ie=Math.sqrt(variance*(1/sw+mx*mx/xx));
            const cov=-variance*mx/xx;

            const critical=weighted
                ?({0.9:1.644853627,0.95:1.959963985,0.99:2.575829304}[confidence])
                :tcrit(df,confidence);

            const r2=tss>0?1-rss/tss:null;

            return {
                n,df,slope,intercept,se,ie,cov,critical,
                ci:[slope-critical*se,slope+critical*se],
                interceptCI:[intercept-critical*ie,intercept+critical*ie],
                r2,
                adjustedR2:r2!==null&&df>0
                    ?1-(1-r2)*(n-1)/df:null,
                rmse:Math.sqrt(mean(residuals.map(r=>r*r))),
                chi2:weighted?rss:null,
                reduced:weighted&&df>0?rss/df:null,
                residuals
            };
        }

        function transport(f,sheet){
            if(!f||!Number.isFinite(f.slope)||f.slope===0)
                return null;

            const n=1/(q*Math.abs(f.slope))/1e4;
            const mu=sheet?Math.abs(f.slope)/sheet.rs*1e4:null;

            const ci=f.ci.every(Number.isFinite)?[
                1/(q*Math.max(...f.ci.map(Math.abs)))/1e4,
                f.ci[0]*f.ci[1]<=0
                    ?Infinity
                    :1/(q*Math.min(...f.ci.map(Math.abs)))/1e4
            ]:null;

            return {
                n,mu,ci,
                un:n*f.se/Math.abs(f.slope),
                umu:sheet&&sheet.u!=null
                    ?mu*Math.hypot(f.se/f.slope,sheet.u/sheet.rs)
                    :null
            };
        }

        return {vdp,tcrit,fit,transport};
    })();


    // Read-only Hall analysis of original measurement files.
    const HallFiles = (() => {
        const number = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[Ee][+-]?\\d+)?';
        const mean = a => a.reduce((s,v)=>s+v,0)/a.length;
        const uncertainty = a => a.every(v=>Number.isFinite(v)&&v>=0)
            ? Math.hypot(...a)/a.length : null;

        function scalar(text,pattern) {
            const m=text.match(new RegExp(pattern+'\\s*('+number+')','im'));
            return m?Number(m[1]):null;
        }

        function reported(text,pattern,scale=1) {
            const m=text.match(new RegExp(
                pattern+'\\s*('+number+')(?:\\s*(?:\\+/-|±)\\s*('+number+'))?',
                'im'
            ));
            return m?{
                value:Number(m[1])*scale,
                u:m[2]===undefined?null:Number(m[2])*scale
            }:null;
        }

        function parse(text,name='measurement.dat') {
            const lines=text.replace(/\r/g,'').split('\n');
            const sweep=/Bsweepdata/i.test(text);
            const vdp=/VdP geometry/i.test(text);
            const d={
                name,text,
                kind:sweep?'sweep':vdp?'vdp':'unknown',
                current:scalar(text,'^current:'),
                temperature:scalar(text,'^T\\s*='),
                contacts:[],rows:[],points:[],warnings:[],
                software:{
                    rs:reported(text,'^sheet resistance:',
                        /sheet resistance:.*kOhm/i.test(text)?1000:1),
                    hall:reported(text,'^Hall resistance:'),
                    density:reported(text,
                        '^2D density\\s*\\[m\\^-2\\]:\\s*(?:\\([^)]*\\))?',1e-4),
                    mobility:reported(text,
                        '^mobility\\s*\\[m\\^2/Vs\\]:',1e4)
                }
            };

            let contacts=false,table=false;
            for(let i=0;i<lines.length;i++) {
                const line=lines[i].trim();

                if(/contact resistances/i.test(line)){
                    contacts=true;
                    continue;
                }

                if(contacts){
                    const m=line.match(new RegExp(
                        '^([A-Za-z0-9]+):\\s*('+number+')$'
                    ));
                    if(m){
                        d.contacts.push({name:m[1],r:Number(m[2])});
                        continue;
                    }
                    if(line)contacts=false;
                }

                if(sweep&&/^B\s*\(T\)/i.test(line)){
                    table=true;
                    continue;
                }

                if(vdp&&/^I\s+U\s+R/i.test(line)){
                    table=true;
                    continue;
                }

                if(!table||!line)continue;

                const a=line.split(/\s+/);

                if(sweep&&a.length>=6&&
                    a.slice(0,6).every(v=>new RegExp('^'+number+'$').test(v))){
                    const [b,temp,r1,u1,r2,u2]=a.map(Number);
                    d.rows.push({b,temp,r1,u1,r2,u2,line:i+1,extra:a.slice(6)});
                    d.points.push({
                        b,y:(r1+r2)/2,
                        u:Math.hypot(u1,u2)/2,
                        temp,line:i+1
                    });
                }else if(vdp&&a.length===5&&
                    /^[A-Za-z]{2}$/.test(a[0])&&
                    /^[A-Za-z]{2}$/.test(a[1])&&
                    a.slice(2).every(v=>new RegExp('^'+number+'$').test(v))){
                    d.rows.push({
                        config:a[0]+' '+a[1],
                        r:Number(a[2]),u:Number(a[3]),
                        b:Number(a[4]),line:i+1
                    });
                }
            }

            if(vdp){
                const group=names=>d.rows.filter(r=>
                    Math.abs(r.b)<1e-10&&names.includes(r.config));

                const a=group(['GH FB','BF HG']);
                const b=group(['BH FG','GF HB']);

                if(a.length&&b.length){
                    d.ra=mean(a.map(r=>r.r));
                    d.rb=mean(b.map(r=>r.r));
                    d.ua=uncertainty(a.map(r=>r.u));
                    d.ub=uncertainty(b.map(r=>r.u));
                    d.sheet=Hall.vdp(d.ra,d.rb);
                    d.reciprocity={
                        a:a.map(r=>r.r),
                        b:b.map(r=>r.r)
                    };
                }else{
                    d.warnings.push(
                        'Unsupported or incomplete VdP contact configuration.'
                    );
                }

                for(const field of [...new Set(d.rows.map(r=>r.b))]){
                    const x=d.rows.filter(r=>r.b===field&&r.config==='GB FH');
                    const y=d.rows.filter(r=>r.b===field&&r.config==='HF BG');
                    if(!x.length||!y.length)continue;
                    const ux=uncertainty(x.map(r=>r.u));
                    const uy=uncertainty(y.map(r=>r.u));
                    d.points.push({
                        b:field,
                        y:(mean(y.map(r=>r.r))-mean(x.map(r=>r.r)))/2,
                        u:ux!==null&&uy!==null?Math.hypot(ux,uy)/2:null,
                        temp:d.temperature
                    });
                }
            }

            if(d.kind==='unknown')
                d.warnings.push('Unrecognized measurement format.');

            if(!d.points.length)
                d.warnings.push('No supported Hall configurations found.');

            if(d.temperature!==null&&
                (d.temperature<0||d.temperature>500))
                d.warnings.push(
                    'Check reported PT100 temperature: '+d.temperature+' K.'
                );

            if(sweep&&d.points.some(p=>Math.abs(p.b)>20))
                d.warnings.push(
                    'Unusually large magnetic field. Check raw rows and fit range.'
                );

            return d;
        }

        function rawPaths(entry) {
            const parent=(entry.mainfile||'').split('/').slice(0,-1).join('/');
            return [...new Set((entry.data.results||[])
                .map(r=>r.name)
                .filter(n=>typeof n==='string'&&
                    /^[^/\\]+\.dat$/i.test(n))
                .map(n=>parent?parent+'/'+n:n))];
        }

        async function load(base,entry,fetcher=root.fetch.bind(root)){
            const paths=rawPaths(entry);
            const files=[];
            for(const path of paths){
                const url=rawImageUrl(base,entry,path);
                try{
                    if(!url)throw Error('Invalid raw file path');
                    const response=await fetcher(url,{
                        credentials:'same-origin'
                    });
                    if(!response.ok)
                        throw Error('HTTP '+response.status);

                    const bytes=await response.arrayBuffer();
                    if(bytes.byteLength>10*1024*1024)
                        throw Error('File exceeds 10 MB limit');

                    const text=new TextDecoder('windows-1252').decode(bytes);
                    files.push({...parse(text,path),url});
                }catch(error){
                    files.push({
                        name:path,url,error:error.message,
                        points:[],contacts:[],rows:[]
                    });
                }
            }
            return files;
        }

        function groups(files){
            const result=new Map();
            for(const d of files){
                if(d.error||!d.points.length)continue;
                // Unknown conditions must never silently pool.
                const key=d.kind==='sweep'||
                    d.current===null||d.temperature===null
                    ?d.name
                    :JSON.stringify([d.kind,d.current,d.temperature]);
                if(!result.has(key))result.set(key,[]);
                result.get(key).push(d);
            }
            return [...result.values()];
        }

        return {parse,rawPaths,load,groups};
    })();


    const HallSummary = (() => {
        const Q = 1.602176634e-19;
        const mean = a => a.reduce((s,v)=>s+v,0)/a.length;

        // Student-t quantile, two-sided 95% confidence.
        // Integrate in angular coordinates to avoid infinite limits.
        function t95(df){
            if(!Number.isInteger(df)||df<1)return NaN;

            function integral(limit){
                const n=1024;
                const h=limit/n;
                const f=x=>Math.pow(Math.cos(x),df-1);
                let sum=f(0)+f(limit);

                for(let i=1;i<n;i++)
                    sum+=(i%2?4:2)*f(i*h);

                return sum*h/3;
            }

            const total=integral(Math.PI/2);
            let lo=0,hi=Math.PI/2;

            for(let i=0;i<55;i++){
                const m=(lo+hi)/2;

                if(integral(m)/total<0.95)
                    lo=m;
                else
                    hi=m;
            }

            return Math.sqrt(df)*Math.tan((lo+hi)/2);
        }

        function statistics(values){
            const a=values.filter(Number.isFinite);
            const n=a.length;

            if(!n)return null;

            const value=mean(a);
            const sd=n>1
                ?Math.sqrt(a.reduce(
                    (s,v)=>s+(v-value)**2,0
                )/(n-1))
                :null;

            const u=sd===null?null:sd/Math.sqrt(n);
            const half=u===null?null:t95(n-1)*u;

            return {
                value,n,sd,u,
                ci:half===null?null:[
                    value-half,value+half
                ]
            };
        }

        function originFit(points){
            const p=points.filter(v=>
                Number.isFinite(v.b)&&
                Number.isFinite(v.y)&&v.b!==0
            );

            const n=p.length;
            const df=n-1;

            if(df<1)return null;

            const xx=p.reduce((s,v)=>s+v.b*v.b,0);
            if(!(xx>0))return null;

            const slope=p.reduce(
                (s,v)=>s+v.b*v.y,0
            )/xx;

            const residuals=p.map(v=>v.y-slope*v.b);
            const sse=residuals.reduce((s,v)=>s+v*v,0);
            const sst=p.reduce((s,v)=>s+v.y*v.y,0);

            const residualSD=Math.sqrt(sse/df);
            const se=residualSD/Math.sqrt(xx);
            const critical=t95(df);

            return {
                slope,se,n,df,critical,
                intercept:0,
                residuals,
                residualSD,
                rmse:Math.sqrt(sse/n),
                r2:sst>0?1-sse/sst:null,
                ci:[
                    slope-critical*se,
                    slope+critical*se
                ],
                points:p
            };
        }

        // Explicit room-temperature assumption for this series.
        function groups(files,roomTemperature=false){
            const result=new Map();

            for(const d of files){
                if(d.error||!d.points.length)continue;

                const temperature=
                    roomTemperature&&d.kind==='vdp'
                        ?296:d.temperature;

                const key=d.kind==='sweep'||
                    d.current===null||temperature===null
                    ?d.name
                    :JSON.stringify([
                        d.kind,d.current,temperature
                    ]);

                if(!result.has(key)){
                    result.set(key,{
                        kind:d.kind,
                        current:d.current,
                        temperature,
                        files:[]
                    });
                }

                result.get(key).files.push(d);
            }

            return [...result.values()];
        }

        function oddPoints(files){
            const result=[];

            for(const d of files){
                if(d.kind!=='vdp')continue;

                const positive=d.points.filter(p=>p.b>0);
                const negative=d.points.filter(p=>p.b<0);

                for(const p of positive){
                    const m=negative.find(v=>
                        Math.abs(v.b+p.b)<1e-8
                    );

                    if(!m)continue;

                    const y=(p.y-m.y)/2;

                    const u=Number.isFinite(p.u)&&
                        Number.isFinite(m.u)
                        ?Math.hypot(p.u,m.u)/2:null;

                    result.push({
                        b:p.b,y,u,
                        offset:(p.y+m.y)/2,
                        file:d.name
                    });
                }
            }

            return result;
        }

        function transport(fit,sheet){
            if(!fit||!Number.isFinite(fit.slope)||
                fit.slope===0)return null;

            const m=fit.slope;
            const a=Math.abs(m);

            const n=1e-4/(Q*a);
            const un=n*fit.se/a;

            const crossesZero=
                fit.ci[0]<=0&&fit.ci[1]>=0;

            const absLimits=fit.ci.map(Math.abs);

            const densityCI=[
                1e-4/(Q*Math.max(...absLimits)),
                crossesZero?Infinity:
                    1e-4/(Q*Math.min(...absLimits))
            ];

            let mu=null,umu=null;

            if(sheet&&sheet.value>0){
                mu=1e4*a/sheet.value;

                if(Number.isFinite(sheet.u)){
                    umu=mu*Math.hypot(
                        fit.se/a,
                        sheet.u/sheet.value
                    );
                }
            }

            return {
                n,un,mu,umu,densityCI,
                type:crossesZero?'Unresolved':
                    m<0?'n-type':'p-type'
            };
        }

        return {
            t95,statistics,originFit,
            groups,oddPoints,transport
        };
    })();

    async function renderHall(card,files,node,plotLibrary){
        const H=HallSummary;

        const fmt=v=>Number.isFinite(v)
            ?Number(v.toPrecision(5)).toString()
            :v===Infinity?'Unbounded':'Not available';

        function estimate(v,u){
            if(!Number.isFinite(v))return 'Not available';

            if(!Number.isFinite(u))
                return fmt(v)+' ± n/a';

            if(u===0)return fmt(v)+' ± 0';

            const digits=Math.floor(Math.log10(Math.abs(u)))-1;
            const step=Math.pow(10,digits);

            const vv=Math.round(v/step)*step;
            const uu=Math.round(u/step)*step;

            const exponent=Math.floor(Math.log10(Math.abs(v)||1));

            if(exponent>=5||exponent<=-3){
                const scale=Math.pow(10,exponent);
                const decimals=Math.max(
                    0,Math.min(12,exponent-digits)
                );

                return '('+
                    (vv/scale).toFixed(decimals)+' ± '+
                    (uu/scale).toFixed(decimals)+
                    ') × 10^'+exponent;
            }

            const decimals=Math.max(0,Math.min(12,-digits));

            return vv.toFixed(decimals)+' ± '+
                uu.toFixed(decimals);
        }

        const ci=a=>Array.isArray(a)
            ?a.map(fmt).join(' … '):'Not available';

        function table(host,headers,rows){
            const wrap=node('div',null,'layer-table-wrap');
            const t=node('table',null,'layer-table');
            const head=node('thead');
            const hr=node('tr');
            const body=node('tbody');

            headers.forEach(h=>hr.append(node('th',h)));
            head.append(hr);

            for(const values of rows){
                const r=node('tr');
                values.forEach(v=>
                    r.append(node('td',String(v??'—')))
                );
                body.append(r);
            }

            t.append(head,body);
            wrap.append(t);
            host.append(wrap);
        }

        function details(host,title){
            const d=node('details');
            d.style.marginTop='8px';
            d.append(node('summary',title));
            host.append(d);
            return d;
        }

        function metric(host,label,value,unit){
            const item=node('div');

            item.style.cssText=
                'padding:13px 15px;'+
                'border-bottom:1px solid rgba(120,100,150,.16)';

            const title=node('div',label);
            title.style.cssText=
                'font-size:12px;opacity:.8;margin-bottom:5px';

            const val=node('div',value);
            val.style.cssText=
                'font-size:21px;font-weight:700;'+
                'line-height:1.35;overflow-wrap:anywhere';

            const u=node('div',unit);
            u.style.cssText='font-size:12px;opacity:.8';

            item.append(title,val,u);
            host.append(item);
        }

        async function plot(host,traces,x,y,title,height=390){
            const target=node('div',null,'dossier-plot');

            target.style.cssText=
                'width:100%;min-width:0;';

            host.append(target);

            const lib=await plotLibrary();

            if(!target.isConnected)return;

            await lib.newPlot(target,traces,{
                title:{text:title,font:{size:16}},
                xaxis:{
                    title:x,
                    automargin:true,
                    zeroline:true,
                    zerolinecolor:'#999'
                },
                yaxis:{
                    title:y,
                    automargin:true,
                    zeroline:true,
                    zerolinecolor:'#999'
                },
                autosize:true,height,
                margin:{l:70,r:20,t:45,b:95},
                legend:{
                    orientation:'h',
                    x:0.5,xanchor:'center',
                    y:-0.24,yanchor:'top',
                    font:{size:11}
                },
                hovermode:'closest'
            },{
                responsive:true,
                displaylogo:false
            });

            return target;
        }

        if(!files.length){
            card.append(node('p','No Hall DAT files found.'));
            return;
        }

        const available=files.filter(d=>!d.error);

        card.append(node('h4','Hall transport'));

        // Default to 296 K only for the known RT test series.
        // Other datasets retain their recorded temperature.
        const knownRT=available.length>0&&
            available.every(d=>
                d.kind==='vdp'&&
                /^m82762_A_/i.test(d.name.split('/').pop())
            );

        const settings=details(card,'Analysis settings');

        const rtLabel=node('label');
        const rt=node('input');

        rt.type='checkbox';
        rt.checked=knownRT;

        rtLabel.append(
            rt,
            node('span',' Assume room temperature (296 K) for VdP files')
        );

        settings.append(rtLabel);

        settings.append(node('p',
            'Original PT100 readings are preserved. '+
            'Room-temperature mode overrides them only for analysis.'
        ));

        const output=node('div');
        card.append(output);

        let generation=0;

        async function draw(){
            const token=++generation;

            if(root.Plotly){
                for(const target of output.querySelectorAll('.dossier-plot')){
                    if(target._fullLayout)root.Plotly.purge(target);
                }
            }

            output.replaceChildren();

            const groups=H.groups(available,rt.checked);

            for(const group of groups){
                if(token!==generation)return;

                const section=node('section');
                section.style.marginTop='12px';

                output.append(section);

                const g=group.files;

                const raw=g.flatMap(d=>d.points.map(p=>({
                    ...p,file:d.name
                })));

                const meta=node('p',
                    fmt(group.temperature)+' K · '+
                    fmt(group.current)+' µA · '+
                    g.length+' file(s) · '+
                    raw.length+' raw Hall points'
                );

                meta.style.cssText=
                    'font-size:12px;opacity:.8;margin:5px 0 12px';

                section.append(meta);

                const layout=node('div');
                layout.style.cssText=
                    'display:flex;flex-wrap:wrap;'+
                    'align-items:stretch;gap:16px';

                const graph=node('div');
                graph.style.cssText=
                    'flex:2.5 1 420px;min-width:0';

                const results=node('div');
                results.style.cssText=
                    'flex:1 1 235px;min-width:0;'+
                    'border:1px solid rgba(120,100,150,.22);'+
                    'border-radius:8px;overflow:hidden';

                layout.append(graph,results);
                section.append(layout);

                const sheet=H.statistics(
                    g.filter(d=>d.sheet)
                     .map(d=>d.sheet.rs)
                );

                let fit=null;
                let fitPoints=[];
                let odd=false;

                if(group.kind==='vdp'){
                    fitPoints=H.oddPoints(g);
                    fit=H.originFit(fitPoints);
                    odd=true;
                }else{
                    // Sweep data retain a free intercept.
                    // Do not impose a zero crossing on raw sweeps.
                    fitPoints=raw;
                    fit=Hall.fit(fitPoints,false,0.95);
                }

                const tr=H.transport(fit,sheet);

                metric(results,'Sheet resistance',
                    estimate(
                        sheet?sheet.value/1000:null,
                        Number.isFinite(sheet?.u)
                            ?sheet.u/1000:null
                    ),'kΩ/□');

                metric(results,'Hall coefficient (2D)',
                    estimate(fit?.slope,fit?.se),'Ω/T');

                metric(results,'Carrier concentration',
                    estimate(tr?.n,tr?.un),'cm⁻²');

                metric(results,'Mobility',
                    estimate(tr?.mu,tr?.umu),'cm²/(V s)');

                metric(results,'Carrier type',
                    tr?.type||'Not available',
                    'Based on Hall sign convention');

                const foot=node('p',
                    '± standard uncertainty (1σ). '+
                    'Fit confidence level: 95%.'
                );

                foot.style.cssText=
                    'font-size:11px;padding:8px 15px;opacity:.8';

                results.append(foot);

                const traces=[];

                if(odd){
                    // All independent positive-field pairs.
                    // Negative points are display-only mirrors.
                    const display=fitPoints.flatMap(p=>[
                        {...p},
                        {...p,b:-p.b,y:-p.y}
                    ]).sort((a,b)=>a.b-b.b);

                    traces.push({
                        x:display.map(p=>p.b),
                        y:display.map(p=>p.y),
                        text:display.map(p=>p.file.split('/').pop()),
                        mode:'markers',
                        name:'Antisymmetrized data',
                        marker:{color:'#2869a6',size:7},
                        error_y:{
                            type:'data',
                            array:display.map(p=>p.u),
                            visible:display.every(p=>
                                Number.isFinite(p.u)
                            ),
                            color:'#2869a6',
                            thickness:1
                        }
                    });

                    // Raw points remain visible for offset diagnostics.
                    traces.push({
                        x:raw.map(p=>p.b),
                        y:raw.map(p=>p.y),
                        text:raw.map(p=>p.file.split('/').pop()),
                        mode:'markers',
                        name:'Original Hall data',
                        marker:{
                            color:'#777',
                            size:6,
                            symbol:'circle-open'
                        }
                    });
                }else{
                    traces.push({
                        x:raw.map(p=>p.b),
                        y:raw.map(p=>p.y),
                        mode:'markers',
                        name:'Sweep data',
                        marker:{color:'#2869a6',size:5}
                    });
                }

                if(fit){
                    const bmax=Math.max(
                        ...raw.map(p=>Math.abs(p.b))
                    );

                    const x=[-bmax,bmax];
                    const intercept=odd?0:fit.intercept;

                    traces.push({
                        x,
                        y:x.map(b=>intercept+fit.slope*b),
                        mode:'lines',
                        name:'Linear fit',
                        line:{color:'#2869a6',width:2.5}
                    });

                    for(let i=0;i<2;i++){
                        traces.push({
                            x,
                            y:x.map(b=>intercept+fit.ci[i]*b),
                            mode:'lines',
                            name:'95% slope limits',
                            legendgroup:'slope-limits',
                            showlegend:i===0,
                            line:{
                                color:'#b94c43',
                                dash:'dash',
                                width:1.5
                            }
                        });
                    }
                }

                await plot(
                    graph,traces,
                    'Magnetic field (T)',
                    'Hall resistance (Ω)',
                    'Hall resistance'
                );

                if(token!==generation)return;

                if(!fit){
                    section.append(node('p',
                        'Insufficient independent field pairs '+
                        'for statistical Hall analysis.'
                    ));
                }

                if(tr?.type==='Unresolved'){
                    section.append(node('p',
                        'The 95% slope interval crosses zero. '+
                        'Carrier type and density are not resolved.'
                    ));
                }

                if(group.kind==='sweep'&&
                    raw.some(p=>Math.abs(p.b)>20)){
                    section.append(node('p',
                        'Warning: unusually large sweep field. '+
                        'The displayed fit is provisional; '+
                        'inspect the original measurement.'
                    ));
                }

                const stats=details(section,'Fit statistics and residuals');

                if(fit){
                    table(stats,['Parameter','Value'],[
                        ['Model',odd?
                            'Antisymmetrized origin fit':
                            'Linear fit with free intercept'],
                        ['Independent fit points',fit.n],
                        ['Degrees of freedom',fit.df],
                        ['Slope (Ω/T)',fmt(fit.slope)],
                        ['Slope standard error',fmt(fit.se)],
                        ['95% slope interval',ci(fit.ci)],
                        ['Intercept (Ω)',fmt(fit.intercept)],
                        [odd?'Uncentered R²':'R²',fmt(fit.r2)],
                        ['RMSE (Ω)',fmt(fit.rmse)],
                        ['Residual standard error',
                            fmt(fit.residualSD)],
                        ['Density standard uncertainty',
                            fmt(tr?.un)],
                        ['95% density interval',
                            ci(tr?.densityCI)],
                        ['Mobility standard uncertainty',
                            fmt(tr?.umu)]
                    ]);

                    stats.append(node('p',odd?
                        'Only independent positive-field pairs '+
                        'enter the fit. Mirrored points do not '+
                        'increase the degrees of freedom.':
                        'Slope limits hold the fitted intercept fixed. '+
                        'They are not a full confidence band.'
                    ));

                    stats.append(node('p',
                        'Error bars represent propagated reported SD. '+
                        'The fit uncertainty is estimated from residuals.'
                    ));

                    const residualHost=node('div');
                    stats.append(residualHost);

                    let drawn=false;

                    stats.addEventListener('toggle',async()=>{
                        if(!stats.open||drawn)return;
                        drawn=true;

                        await plot(residualHost,[{
                            x:fitPoints.map(p=>p.b),
                            y:fit.residuals,
                            mode:'markers',
                            name:'Residuals',
                            marker:{color:'#2869a6'}
                        }],
                        'Magnetic field (T)',
                        'Residual (Ω)',
                        'Fit residuals',300);
                    });
                }

                const vdp=details(section,
                    'Van der Pauw analysis and uncertainty');

                if(sheet){
                    table(vdp,['Statistic','Value'],[
                        ['Number of measurements',sheet.n],
                        ['Mean sheet resistance (Ω/□)',
                            fmt(sheet.value)],
                        ['Standard deviation (Ω/□)',
                            fmt(sheet.sd)],
                        ['Standard error (Ω/□)',
                            fmt(sheet.u)],
                        ['95% confidence interval (Ω/□)',
                            ci(sheet.ci)]
                    ]);

                    table(vdp,[
                        'File','RA (Ω)','RB (Ω)',
                        'Form factor','Rs (Ω/□)'
                    ],g.filter(d=>d.sheet).map(d=>[
                        d.name.split('/').pop(),
                        fmt(d.ra),fmt(d.rb),
                        fmt(d.sheet.f),fmt(d.sheet.rs)
                    ]));

                    vdp.append(node('p',
                        'Sheet uncertainty is estimated from '+
                        'between-file repeatability. '+
                        'Mobility propagation assumes independent '+
                        'sheet resistance and Hall slope. '+
                        'Systematic uncertainties are not included.'
                    ));
                }

                const comparison=details(section,
                    'Comparison with measurement software');

                table(comparison,[
                    'File','Rs (Ω/□)','Hall (Ω/T)',
                    'Density (cm⁻²)','Mobility (cm²/Vs)'
                ],g.map(d=>[
                    d.name.split('/').pop(),
                    estimate(d.software.rs?.value,d.software.rs?.u),
                    estimate(d.software.hall?.value,d.software.hall?.u),
                    fmt(d.software.density?.value),
                    fmt(d.software.mobility?.value)
                ]));
            }
        }

        const rawDetails=details(card,
            'Raw measurement files ('+files.length+')');

        for(const d of files){
            const item=details(rawDetails,
                d.name.split('/').pop());

            if(d.url){
                const link=node('a','Open original DAT file');
                link.href=d.url;
                link.target='_blank';
                link.rel='noopener';
                item.append(link);
            }

            if(d.error){
                item.append(node('p',d.error));
                continue;
            }

            table(item,['Metadata','Value'],[
                ['Measurement type',d.kind],
                ['Current (µA)',fmt(d.current)],
                ['Recorded PT100 temperature (K)',
                    fmt(d.temperature)],
                ['Hall points',d.points.length]
            ]);

            if(d.contacts.length){
                table(item,['Contact','Resistance (Ω)'],
                    d.contacts.map(c=>[c.name,fmt(c.r)]));
            }

            for(const warning of d.warnings)
                item.append(node('p',warning));

            const raw=details(item,'Original file content');
            raw.append(node('pre',d.text));
        }

        rt.onchange=()=>draw().catch(error=>
            output.append(node('p',
                'Hall analysis error: '+error.message
            ))
        );

        await draw();
    }

    function mount({life,id,base,host,cache}) {
        const doc=host.ownerDocument, selected=life.byId.get(id), active=new Map(), alive=()=>layout.isConnected&&host.dataset.sample===id;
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
        const panelData=(key,load)=>cache?cache.panel(key,load):load();
        const datasetData=(key,load)=>cache?cache.dataset(key,load):load();
        const urlFor=e=>root.PdiSampleLifecycle.entryUrl(base,e.upload_id,e.entry_id,root.NOMAD_GUI_VERSION);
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
        async function showFigures(card,figures,method) {
            const xrd=method==='XRD';
            const rows=xrd?xrdFigureRows(figures):(figures||[]).filter(f=>Array.isArray(f.figure?.data)).map(f=>[f]);
            for(const row of rows) {
                const group=xrd?node('div',null,'dossier-xrd-row'+(row.length===2?' dossier-xrd-pair':'')):card;
                if(xrd)card.append(group);
                for(const f of row) {
                    const cell=xrd?node('div',null,'dossier-xrd-cell'):group;
                    if(xrd)group.append(cell);
                    cell.append(node('h4',f.label||'Figure'));
                    const map=xrd&&!!rsmKind(f);
                    const target=node('div',null,'dossier-plot'+(map?' dossier-map-plot':''));cell.append(target);
                    const plotly=await plotLibrary();
                    if(target.isConnected) await plotly.newPlot(target,map?compactMapTraces(f.figure.data):f.figure.data,map?compactMapLayout(f.figure.layout):xrd?xrdLayout(f.figure.layout):f.figure.layout||{}, {responsive:true,displaylogo:false});
                }
            }
        }
        async function showAfmImage(card,e,result) {
            const file=afmPreviewFile(result);
            const files=[...new Set([result.image,result.crop_image].filter(Boolean))];
            for(const original of files) {
                const url=rawImageUrl(base,e,original);
                if(!url)continue;
                const a=node('a','Open image file: '+original+' ↗');a.href=url;a.target='_blank';a.rel='noopener';
                const line=node('p');line.append(a);card.append(line);
            }
            const flt=files.filter(f=>typeof f==='string'&&/\.flt$/i.test(f));
            for(const raw of flt) {
                const status=node('p','Loading AFM topography…');card.append(status);
                try {
                    const preview=await datasetData('flt:'+e.upload_id+':'+raw,()=>loadFltPreview(base,e,raw));
                    if(!card.isConnected)return;
                    status.textContent=preview.name+' · '+preview.resolution.join(' × ')+' pixels · '+(preview.stride>1?'Subsampled preview (step '+preview.stride+')':'Full resolution')+
                        (preview.flattening==='first-order-line'?' · First-order line flatten (preview only)':'');
                    const plot=afmPlot(preview), target=node('div',null,'dossier-plot dossier-map-plot');
                    card.append(target);
                    const plotly=await plotLibrary();
                    if(target.isConnected)await plotly.newPlot(target,plot.data,plot.layout,{responsive:true,displaylogo:false});
                }catch(error){status.textContent='Could not display FLT: '+error.message;}
            }
            if(!file) {
                if(!flt.length&&files.length)card.append(node('p','No browser-compatible image linked. Use the original file link.'));
                return;
            }
            const url=rawImageUrl(base,e,file);
            if(!url){card.append(node('p','Invalid AFM image reference.'));return;}
            const img=node('img');img.loading='lazy';img.alt='AFM surface image';img.src=url;
            img.onerror=()=>{img.replaceWith(node('p','Could not display the linked AFM image. Check the original file link.'));};
            card.append(img);
        }
        async function renderPanel(method,panel) {
            if(method==='Overview') {
                for(const stage of catalog.stages) {
                    const p=node('div',stage.scope+' · '+nameOf(stage.entry),'dossier-dataset');
                    if(stage.entry)p.append(node('br'),linkFor(stage.entry));panel.append(p);
                }return;
            }
            if(method==='Layer structure') {
                const layers=await panelData('layers:'+id,()=>loadLayers(base,id));
                if(layers.length) panel.append(renderLayerTable(layers,node,linkFor));
                else panel.append(node('p','No layer references available.'));
                return;
            }
            if(method==='Process history') {
                panel.append(node('p','Full verified process history (independent of measurement scope).'));
                const rows=await panelData('history:'+id,()=>history(base,life,id));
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
                    if(method==='Hall')fields.results={name:'*'};
                    if(method==='AFM')fields.results={image:'*',crop_image:'*',roughness:'*',scale:'*',surface_features:'*'};
                    const [e]=await datasetData(item.id+':'+(method==='AFM'?'afm':method==='Hall'?'hall':'figures'),()=>archives(base,[item.id],fields));
                    if(!e)throw Error('Entry inaccessible');
                    card.append(node('h3',nameOf(e)),linkFor(e));
                    if(method==='Hall'){
                        const files=await datasetData(
                            'hall-raw:'+e.entry_id,
                            ()=>HallFiles.load(base,e)
                        );
                        if(card.isConnected)
                            await renderHall(card,files,node,plotLibrary);
                        if(files.length)continue;
                    }
                    if(method==='AFM')for(const r of e.data.results||[]) {
                        const file=r.image||r.crop_image;
                        if(file)await showAfmImage(card,e,r);
                        const parts=[];if(r.roughness!=null)parts.push('RMS roughness: '+r.roughness+' pm');if(r.scale!=null)parts.push('Scale: '+r.scale+' nm');if(r.surface_features)parts.push(r.surface_features);
                        if(parts.length)card.append(node('p',parts.join(' · ')));
                    }
                    let figures=e.data.figures||[];
                    if(method==='Shutters')figures=figures.filter(f=>/shutter/i.test(f.label||''));
                    if(method==='Pyrometry')figures=figures.filter(f=>/temperat/i.test(f.label||''));
                    if(method==='Growth')figures=figures.filter(f=>!/shutter|reflect/i.test(f.label||''));
                    if(method==='Reflectometry'&&item.inline)figures=figures.filter(f=>/reflect|laser/i.test(f.label||''));
                    await showFigures(card,figures,method);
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
        panelData('discover:'+id,()=>discover(base,life,id)).then(data=>{if(!alive())return;catalog=data;loading=false;status.textContent=data.issues.length?data.issues.join(' · '):'Linked data discovered. Select one or more methods.';renderMenu();}).catch(e=>{if(alive()){loading=false;status.textContent=e.message;renderMenu();}});
    }
    return {Hall,HallFiles,HallSummary,growthGroups,layerSummary,loadLayers,renderLayerTable,openDossierPanel,closeDossierPanel,positionOf,reflectometryLink,lineage,relation,matchMeasurement,experimentLinks,uniqueLinks,methodOf,pages,discover,history,createCatalog,xrdFigureRows,xrdLayout,rsmKind,compactMapLayout,compactMapTraces,rawImageUrl,afmPreviewFile,loadFltPreview,afmPlot,mount};
});
