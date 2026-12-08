const test = require('node:test');
const assert = require('node:assert/strict');
const {build, SUBSTRATE, STACK, refId, query} = require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
const ref = id => ({reference: '../uploads/u/archive/' + id + '#data'});
const sample = (id, m_def, fields = {}) => ({entry_id:id, data:{m_def, lab_id:id, ...fields}});
const geom = {width:0.01, length:0.01, height:0.00075};
test('five holder positions map to independent growth outputs, not a shared wafer or a name prefix', () => {
    const samples = [], positions = [], outputs = [];
    for (const pos of ['A','B','C','D','E']) {
        samples.push(sample('input'+pos, SUBSTRATE, {geometry:geom}),
            sample('growth'+pos, STACK, {lab_id:'M84315_'+pos, substrate:ref('input'+pos)}));
        positions.push({name:pos, substrate:ref('input'+pos)});
        outputs.push(ref('growth'+pos));
    }
    samples.push(sample('unrelated', STACK, {lab_id:'M84315_F', geometry:geom}));
    const lifecycle = build(samples,
        [{data:{lab_id:'M84315', datetime:'2026-01-02', substrate_holder:ref('h'), samples:outputs}}],
        [{entry_id:'h',data:{positions}}], []);
    for (const pos of ['A','B','C','D','E']) {
        assert.deepEqual([...lifecycle.ancestry('growth'+pos)], ['growth'+pos,'input'+pos]);
        assert.equal(lifecycle.available(lifecycle.byId.get('input'+pos)),false);
        assert.equal(lifecycle.available(lifecycle.byId.get('growth'+pos)),true);
        assert.equal(lifecycle.isStartingStack('growth'+pos),false);
        assert.deepEqual(lifecycle.growthRunsFor('growth'+pos), ['M84315']);
        assert.deepEqual(lifecycle.rootFields(lifecycle.byId.get('growth'+pos)).geometry,geom);
    }
    assert.equal(lifecycle.isStartingStack('unrelated'),true);
    assert.deepEqual(lifecycle.growthRunsFor('unrelated'), []);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('unrelated')), STACK);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('inputA')), SUBSTRATE);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('growthA')), 'growth_sample');
});
test('cut, grow, overgrow, cut again: only physical leaves selectable', () => {
    const samples = [
        sample('wafer',SUBSTRATE,{geometry:{width:.02,length:.02}}),
        sample('child',SUBSTRATE,{geometry:geom,parent_sample:ref('wafer')}),
        sample('first',STACK,{lab_id:'G1_A',substrate:ref('child'),grown:true}),
        sample('second',STACK,{lab_id:'G2_A',substrate:ref('child')}),
        sample('cut1',STACK,{geometry:{width:.005,length:.005},parent_sample:ref('second')}),
        sample('cut2',STACK,{parent_sample:ref('second')})
    ];
    const lifecycle = build(samples,[
        {data:{lab_id:'G1',datetime:'2026-01-03',substrate_holder:ref('h1'),samples:[ref('first')]}},
        {data:{lab_id:'G2',datetime:'2026-01-05',substrate_holder:ref('h2'),samples:[ref('second')]}}
    ],[
        {entry_id:'h1',data:{positions:[{name:'A',substrate:ref('child')}]}},
        {entry_id:'h2',data:{positions:[{name:'A',substrate:ref('first')}]}}
    ],[
        {data:{datetime:'2026-01-02',parent_sample:ref('wafer'),children_samples:[ref('child')]}},
        {data:{datetime:'2026-01-06',parent_sample:ref('second'),children_samples:[ref('cut1'),ref('cut2')]}}
    ]);
    assert.deepEqual(samples.filter(lifecycle.available).map(x=>x.entry_id),['cut1','cut2']);
    assert.deepEqual([...lifecycle.ancestry('cut1')],['cut1','second','first','child','wafer']);
    assert.equal(lifecycle.isStartingStack('cut1'),false);
    assert.deepEqual(lifecycle.growthRunsFor('cut1'), ['G2', 'G1']);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('cut1')), 'growth_sample');
    assert.equal(lifecycle.historyApplies('cut1','first','2026-01-04'),true);
    assert.equal(lifecycle.historyApplies('cut1','first','2026-01-06'),false);
    assert.equal(lifecycle.historyApplies('cut1','cut2','2026-01-04'),false);
    assert.equal(lifecycle.rootFields(lifecycle.byId.get('cut2')).geometry,null);
});
test('legacy tags and cut parent without generated child remain unavailable; grown stack alone remains usable', () => {
    const samples = [sample('old',SUBSTRATE,{tags:['grown']}),sample('cut',SUBSTRATE),
        sample('stack',STACK,{grown:true})];
    const lifecycle = build(samples,[],[],[{data:{parent_sample:ref('cut')}}]);
    assert.deepEqual(samples.filter(lifecycle.available).map(x=>x.entry_id),['stack']);
    assert.equal(refId(ref('abc')),'abc');
    assert.equal(refId('not a ref'),null);
});
test('pagination follows next cursor and rejects incomplete response', async () => {
    const old = global.fetch;
    let requests = [];
    global.fetch = async (_, req) => {
        requests.push(JSON.parse(req.body));
        const first = requests.length === 1;
        return {ok:true,json:async()=>({
            data:[{entry_id:first?'a':'b',archive:{data:{m_def:STACK},metadata:{upload_id:'u'}}}],
            pagination:first?{next_page_after_value:'next'}:{}
        })};
    };
    try {
        const rows = await query('/api/v1',STACK);
        assert.deepEqual(rows.map(x=>x.entry_id),['a','b']);
        assert.equal(requests[1].pagination.page_after_value,'next');
        global.fetch = async()=>({ok:true,json:async()=>({data:[{entry_id:'bad',archive:{}}]})});
        await assert.rejects(query('/api/v1',STACK),/Missing sample provenance/);
    } finally {global.fetch=old;}
});
