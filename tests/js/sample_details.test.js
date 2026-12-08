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
