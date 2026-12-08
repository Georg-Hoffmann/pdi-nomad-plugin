const test = require('node:test');
const assert = require('node:assert/strict');
const Life = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
const Details = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js');
const ref=id=>({reference:'../uploads/u/archive/'+id+'#/data'});
const entry=(id,type,more={})=>({entry_id:id,data:{m_def:type,lab_id:id,...more}});
const substrate=entry('sub',Life.SUBSTRATE);
const first=entry('m1_A',Life.STACK,{substrate:ref('sub'),datetime:'2025-01-01',parent_sample:ref('sub')});
const current=entry('m2_A',Life.STACK,{substrate:ref('sub'),datetime:'2025-02-01',parent_sample:ref('m1_A')});
const sibling=entry('m2_B',Life.STACK,{substrate:ref('other')});
const exp=entry('exp',Life.EXP,{lab_id:'m2',datetime:'2025-02-01',samples:[ref('m2_A'),ref('m2_B')],
    growth_run_logfiles:ref('growth'),characterization:{afm:[ref('ambiguous')],
        xrd:[{...ref('xrd-a'),sample_id:'m2_A'},{...ref('xrd-b'),sample_id:'m2_B'}]}});
const life={...Life.build([substrate,first,current,sibling],[exp],[],[]),experiments:[exp],cuts:[]};
test('sample dossier includes physical substrate and predecessors, never siblings',()=>{
    const stages=Details.lineage(life,'m2_A');
    assert.deepEqual(stages.map(x=>x.id),['m2_A','m1_A','sub']);
    assert.equal(stages[2].scope,'Original substrate');
    const matches=Details.matchMeasurement(life,'m2_A',stages,{samples:[ref('sub'),ref('m2_B')],datetime:'2024-12-01'});
    assert.deepEqual(matches,[{stage:'sub',scope:'Original substrate'}]);
});
test('legacy substrate link is labeled unverified, not treated as physical ancestry',()=>{
    const unknown=entry('old',Life.STACK,{substrate:ref('sub')});
    const l=Life.build([substrate,unknown],[],[],[]);
    const stages=Details.lineage(l,'old');
    assert.equal(stages[1].physical,false);
    assert.match(Details.matchMeasurement(l,'old',stages,{samples:[ref('sub')]} )[0].scope,/not verified/);
});
test('run-wide characterization does not become individual sample data, explicit XRD sample ID is respected',()=>{
    const links=Details.experimentLinks(life,'m2_A',Details.lineage(life,'m2_A'));
    assert.ok(links.some(x=>x.id==='growth'&&x.stage==='m2_A'));
    assert.ok(links.some(x=>x.id==='xrd-a'&&x.stage==='m2_A'));
    assert.ok(!links.some(x=>x.id==='xrd-b'));
    assert.equal(links.find(x=>x.id==='ambiguous').stage,null);
    assert.match(links.find(x=>x.id==='ambiguous').scope,/unverified/);
    const dedup=Details.uniqueLinks([...links,{id:'ambiguous',method:'AFM',stage:'m2_A',scope:'Current sample'}]);
    assert.equal(dedup.find(x=>x.id==='ambiguous').stage,'m2_A');
});
test('reverse reference metadata pagination follows cursor; errors are not empty results',async()=>{
    const requests=[];
    const fetcher=async (url,opts)=>{
        requests.push(JSON.parse(opts.body));
        return {ok:true,json:async()=>({data:[{entry_id:'e'+requests.length}],pagination:requests.length===1?{next_page_after_value:'next'}:{}})};
    };
    const result=await Details.pages('/api','/entries/query',{'entry_references.target_entry_id':{any:['sub']}},{include:['entry_id']},fetcher);
    assert.equal(result.length,2);assert.equal(requests[1].pagination.page_after_value,'next');
    await assert.rejects(Details.pages('/api','/entries/query',{}, {},async()=>({ok:false,status:422})),/422/);
});
test('laser reflectance is centre A, never the individual measurement of an off-centre position',()=>{
    const lr = {laser_reflectance_intensity:{value:'/hdf5#/lr/value',time:'/hdf5#/lr/time'}};
    const a=Details.experimentLinks(life,'m2_A',Details.lineage(life,'m2_A')).find(x=>x.method==='Growth');
    const b=Details.experimentLinks(life,'m2_B',Details.lineage(life,'m2_B')).find(x=>x.method==='Growth');
    assert.equal(a.centerStage,'m2_A');
    assert.equal(Details.reflectometryLink(a,lr).stage,'m2_A');
    assert.equal(Details.reflectometryLink(b,lr).stage,null);
    assert.match(Details.reflectometryLink(b,lr).scope,/not this sample/);
    assert.equal(Details.positionOf('m2',first),null);
    assert.equal(Details.positionOf('m2',sibling),'B');
    assert.equal(Details.reflectometryLink(a,{}),null);
    assert.equal(Details.reflectometryLink(b,ref('lr')).id,'lr');
});
test('run dropdown groups direct outputs once and cut descendants by nearest growth, excludes general stacks',()=>{
    const exp1=entry('exp1',Life.EXP,{lab_id:'m1',samples:[ref('m1_A')]});
    const cut=entry('m2_A_cut',Life.STACK,{parent_sample:ref('m2_A')});
    const general=entry('general',Life.STACK);
    const samples=[sibling,substrate,first,current,cut,general];
    const experiments=[exp,exp1];
    const l={...Life.build(samples,experiments,[],[]),samples,experiments};
    assert.deepEqual(Details.growthGroups(l,Life.STACK),[
        {run:'m1',samples:[{id:'m1_A',name:'m1_A'}]},
        {run:'m2',samples:[{id:'m2_A',name:'m2_A'},{id:'m2_A_cut',name:'m2_A_cut'},{id:'m2_B',name:'m2_B'}]}
    ]);
});
test('layer details decode actual dashboard film archive fields and preserve nominal doping units',()=>{
    const film=entry('film','pdi_nomad_plugin.mbe.materials.ThinFilmMbe',{
        geometry:{height:20e-9},components:[{pure_substance:{molecular_formula:'BaSnO3'}}],
        description:'Nominal dopant: La\nNominal doping value: 1e19 cm^-3\nGrowth notes: test',
        dopants:[{element:'La',doping_level:1e25,atomic_fraction:0.01,mass_fraction:0.02}]
    });
    const data=Details.layerSummary(ref('film'),film);
    assert.equal(data.material,'BaSnO3');
    assert.equal(data.thickness,'20 nm');
    assert.equal(data.nominal,'La · 1e19 cm^-3');
    assert.equal(data.stored,'La · 1e+19 cm⁻³ · 1 at.% · 2 wt.%');
    const missing=Details.layerSummary(ref('film'),entry('film','Film'));
    assert.equal(missing.thickness,'Not specified');
    assert.equal(missing.nominal,'');
    assert.equal(Details.layerSummary(ref('unavailable')).missing,true);
});
test('layers are loaded in a compact batch on demand and remain in stack order',async()=>{
    const calls=[];
    const get=async(base,ids,fields)=>{
        calls.push({ids,fields});
        if(ids[0]==='stack') return [entry('stack',Life.STACK,{layers:[ref('old'),ref('new'),ref('missing')]})];
        return [entry('new','Film',{geometry:{height:2e-9}}),entry('old','Film',{geometry:{height:10e-9}})];
    };
    const rows=await Details.loadLayers('/api','stack',get);
    assert.deepEqual(rows.map(r=>r.name),['old','new','missing']);
    assert.deepEqual(rows.map(r=>r.thickness),['10 nm','2 nm',undefined]);
    assert.equal(rows[2].missing,true);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1].ids,['old','new','missing']);
    assert.deepEqual(calls[1].fields.geometry,{height:'*'});
});
test('sample catalog uses two persistent dropdowns instead of the general stack table',()=>{
    const html=require('node:fs').readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/templates/samples.html'),'utf8');
    assert.match(html,/<select id="runSelect"/);
    assert.match(html,/<select id="sampleSelect"/);
    assert.doesNotMatch(html,/General Thin Film Stacks|<table|catalog'\).hidden/);
    const inline=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(()=>new (require('node:vm').Script)(inline));
});

test('layer table renders four shared headings and one linked row per layer',()=>{
    const node=(tag,text,cls)=>({
        tag,textContent:text,cls,children:[],
        append(...items){this.children.push(...items);}
    });
    const layers=[
        {name:'m8001_A_lyr_1',material:'SnO2',thickness:'20 nm',nominal:'',entry:{entry_id:'a',upload_id:'u'}},
        {name:'m8001_A_lyr_2',material:'BaSnO3',thickness:'50 nm',nominal:'La · 1E19 cm^-3'},
        {name:'missing',missing:true}
    ];
    const wrapper=Details.renderLayerTable(layers,node,()=>node('a','Open NOMAD entry'));
    const [head,body]=wrapper.children[0].children;
    assert.deepEqual(head.children[0].children.map(x=>x.textContent),
        ['Layer ID','Material','Nominal thickness','Nominal doping']);
    assert.equal(body.children.length,3);
    assert.equal(body.children[0].children[0].children[0].textContent,'m8001_A_lyr_1');
    assert.equal(body.children[0].children[3].textContent,'Not specified');
    assert.equal(body.children[1].children[3].textContent,'La · 1E19 cm^-3');
    assert.equal(body.children[2].children[1].colSpan,3);
});
test('dossier panels can collapse, close completely and reopen without duplicates',async()=>{
    const node=(tag,text,cls)=>({
        tag,textContent:text,cls,children:[],
        setAttribute(k,v){this[k]=v;},
        append(...items){for(const item of items){item.parent=this;this.children.push(item);}},
        remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
    });
    const active=new Map(), content=node('div');
    let renders=0;
    const open=method=>Details.openDossierPanel(active,content,node,method,async()=>{renders++;});
    open('Overview');open('Growth');
    const original=active.get('Overview');
    original.open=false;
    open('Overview');
    assert.equal(original.open,true);
    assert.equal(content.children.length,2);
    const close=original.children[0].children[0];
    assert.equal(close['aria-label'],'Close Overview');
    let prevented=false,stopped=false;
    close.onclick({preventDefault(){prevented=true;},stopPropagation(){stopped=true;}});
    assert.ok(prevented&&stopped);
    assert.equal(active.has('Overview'),false);
    assert.equal(content.children.length,1);
    assert.equal(active.has('Growth'),true);
    open('Overview');
    assert.notEqual(active.get('Overview'),original);
    assert.equal(content.children.length,2);
    assert.equal(renders,3);
    await Promise.resolve();
});
