/*
 * Shared native MBE lifecycle operations.
 * Extracted from the existing New MBE Experiment dashboard.
 * No schema, parser or normalizer changes.
 */
(function(root,factory){
    const api=factory();

    if(typeof module!=='undefined'&&module.exports)
        module.exports=api;

    if(root)root.NomadMbeLifecycleWrite=api;

})(typeof window!=='undefined'?window:null,function(){
    'use strict';

function holderWorkflowStatus(data) {
    const tags = Array.isArray(data && data.tags) ? data.tags : [];
    const empty = tags.includes('empty');
    const filled = tags.includes('filled');
    const grown = tags.includes('grown');
    const legacy = tags.includes('ungrown');

    if (legacy || (empty && (filled || grown)) ||
        (grown && !filled) || (!empty && !filled)) {
        return 'unknown';
    }
    return empty ? 'empty' : (grown ? 'grown' : 'filled');
}

function filledPhysicalReference(data) {
    return referenceValue(data && data.substrate_holder);
}

function referenceValue(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return value.reference || '';
}

function entryIdFromReference(reference) {
    if (!reference) return null;
    if (typeof reference === 'object') {
        reference = reference.reference || '';
    }
    const match = String(reference).match(/\/archive\/([^/#?]+)(?:#|$)/);
    return match ? match[1] : null;
}

    function createClient(deps){
        const {
            fetch,
            nomadApiBase,
            PdiSampleLifecycle
        }=deps;

        for(const name of [
            'fetch',
            'nomadApiBase'
        ]){
            if(typeof deps[name]!=='function')
                throw Error('Missing lifecycle dependency: '+name);
        }

        if(!PdiSampleLifecycle)
            throw Error('Sample lifecycle model missing');

async function captureProcessingHistory(filled, writer) {
    const archive = await writer.getArchive(filled.entryId);
    if (archive.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI') {
        throw new Error('Expected original FilledSubstrateHolderPDI.');
    }

    const result = new Map();

    for (const position of archive.data.positions || []) {
        if (!position.substrate) continue;

        const id = entryIdFromReference(
            referenceValue(position.substrate)
        );
        if (!id) {
            throw new Error('Substrate reference cannot be resolved.');
        }

        if (result.has(id)) {
            throw new Error('Duplicate substrate in Filled Holder: ' + id);
        }

        const substrate = await writer.getArchive(id);

        if (![PdiSampleLifecycle.SUBSTRATE, PdiSampleLifecycle.STACK].includes(substrate.data.m_def)) {
            throw new Error('Expected original SubstrateMbe: ' + id);
        }

        const tags = Array.isArray(substrate.data.tags)
            ? [...substrate.data.tags] : [];

        result.set(id, {
            id: id,
            schema: substrate.data.m_def,
            processed: substrate.data.processed === true ||
                tags.includes('processed'),
            tags: tags
        });
    }

    return [...result.values()];
}

async function preserveProcessingHistory(records, writer) {
    for (const record of records) {
        const current = await writer.getArchive(record.id);

        if (current.data.m_def !== record.schema) {
            throw new Error('Substrate schema mismatch: ' + record.id);
        }

        if (current.data.grown !== true) {
            throw new Error(
                'Original normalizer has not confirmed grown=true: ' +
                record.id
            );
        }

        const currentTags = Array.isArray(current.data.tags)
            ? current.data.tags : [];

        // Preserve existing custom tags, but remove the redundant
        // grown text tag. Grown is represented by its Boolean quantity.
        const expectedTags = [...new Set(
            [...record.tags, ...currentTags].filter(
                tag => typeof tag === 'string' &&
                       tag.trim() !== '' &&
                       (record.schema === PdiSampleLifecycle.STACK || tag !== 'grown')
            )
        )];

        const normalizeTags = tags =>
            JSON.stringify([...new Set(tags)].sort());

        const changes = [];

        // Never reset an already processed substrate to false.
        if (record.processed && current.data.processed !== true) {
            changes.push({
                path: 'data/processed',
                action: 'upsert',
                new_value: true
            });
        }

        if (normalizeTags(currentTags) !==
            normalizeTags(expectedTags)) {
            changes.push({
                path: 'data/tags',
                action: 'upsert',
                new_value: expectedTags
            });
        }

        if (changes.length) {
            const response = await fetch(
                nomadApiBase() + '/entries/' +
                encodeURIComponent(record.id) + '/edit',
                {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({changes})
                }
            );

            if (!response.ok) {
                throw new Error(
                    'Substrate status update failed: ' +
                    record.id + ' HTTP ' + response.status
                );
            }
        }

        let verified = false;

        for (let attempt = 0; attempt < 10; attempt++) {
            const after = await writer.getArchive(record.id);
            const tags = Array.isArray(after.data.tags)
                ? after.data.tags : [];

            verified =
                after.data.grown === true &&
                (!record.processed || after.data.processed === true) &&
                normalizeTags(tags) === normalizeTags(expectedTags);

            if (verified) break;

            await new Promise(resolve => setTimeout(resolve, 500));
        }

        if (!verified) {
            throw new Error(
                'Substrate status not verified: ' + record.id
            );
        }
    }
}

async function markFilledHolderGrownInNomad(filled, writer, physicalHolder) {
    if (!filled || !filled.entryId || !physicalHolder) {
        throw new Error('Missing filled or physical holder reference.');
    }

    const before = await writer.getArchive(filled.entryId);
    if (before.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI') {
        throw new Error('Unexpected Filled Holder schema.');
    }

    if (entryIdFromReference(filledPhysicalReference(before.data)) !==
        physicalHolder.entryId) {
        throw new Error('Filled Holder physical reference mismatch.');
    }

    if (before.metadata && before.metadata.published === true) {
        throw new Error('Filled Holder archive is published/read-only.');
    }

    const reserved = new Set(['empty', 'ungrown', 'filled', 'grown']);
    const existing = Array.isArray(before.data.tags)
        ? before.data.tags : [];

    const target = [
        ...new Set([
            ...existing.filter(t => !reserved.has(t)),
            'filled',
            'grown'
        ])
    ];

    const normalized = tags => JSON.stringify([...tags].sort());

    if (normalized(existing) === normalized(target)) return;

    const response = await fetch(
        nomadApiBase() + '/entries/' +
        encodeURIComponent(filled.entryId) + '/edit',
        {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                changes: [{
                    path: 'data/tags',
                    action: 'upsert',
                    new_value: target
                }]
            })
        }
    );

    if (!response.ok) {
        throw new Error(
            'Filled Holder tag update failed: HTTP ' + response.status
        );
    }

    for (let attempt = 0; attempt < 10; attempt++) {
        const after = await writer.getArchive(filled.entryId);
        const tags = Array.isArray(after.data.tags)
            ? after.data.tags : [];

        if (normalized(tags) === normalized(target) &&
            after.data.lab_id === before.data.lab_id &&
            after.data.name === before.data.name) {
            return;
        }

        await new Promise(resolve => setTimeout(resolve, 500));
    }

    throw new Error(
        'Filled Holder tags not verified. Inspect NOMAD before retrying.'
    );
}

async function setPhysicalHolderWorkflowStatus(holder, nextStatus, writer) {
    if (!holder || !holder.entryId || !holder.archiveData) {
        throw new Error('Select a physical substrate holder first.');
    }

    const allowed = {
        unknown: ['empty', 'filled'],
        empty: ['filled'],
        filled: ['grown', 'empty'],
        grown: ['empty']
    };

    const before = await writer.getArchive(holder.entryId);

    if (before.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI') {
        throw new Error('Selected entry is not a physical SubstrateHolderPDI.');
    }

    if (before.metadata && before.metadata.published === true) {
        throw new Error('Published physical holder is read-only.');
    }

    const currentStatus = holderWorkflowStatus(before.data);

    if (currentStatus === nextStatus) {
        holder.archiveData = before.data;
        holder.workflowStatus = currentStatus;
        return before;
    }

    if (!(allowed[currentStatus] || []).includes(nextStatus)) {
        throw new Error(
            'Invalid holder transition: ' +
            currentStatus + ' -> ' + nextStatus
        );
    }

    const snapshot = tags => JSON.stringify(
        [...new Set(
            (Array.isArray(tags) ? tags : [])
                .filter(tag => typeof tag === 'string')
        )].sort()
    );

    if (snapshot(before.data.tags) !==
        snapshot(holder.archiveData.tags)) {
        throw new Error(
            'Physical holder tags changed in NOMAD. Reload before updating.'
        );
    }

    const states = new Set(['empty', 'filled', 'grown', 'ungrown']);
    const preserved = (Array.isArray(before.data.tags)
        ? before.data.tags : [])
        .filter(tag => !states.has(tag));

    const workflowTags = nextStatus === 'empty'
        ? ['empty']
        : nextStatus === 'grown'
            ? ['filled', 'grown']
            : ['filled'];

    const nextTags = [...new Set([...preserved, ...workflowTags])];

    const response = await fetch(
        nomadApiBase() + '/entries/' +
        encodeURIComponent(holder.entryId) + '/edit',
        {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                changes: [{
                    path: 'data/tags',
                    action: 'upsert',
                    new_value: nextTags
                }]
            })
        }
    );

    if (!response.ok) {
        throw new Error(
            'Physical holder tag update failed: HTTP ' +
            response.status
        );
    }

    // Verify the persisted status, not just the HTTP response.
    let verified = null;
    for (let attempt = 0; attempt < 10; attempt++) {
        const after = await writer.getArchive(holder.entryId);
        if (snapshot(after.data.tags) === snapshot(nextTags)) {
            verified = after;
            break;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }

    if (!verified) {
        throw new Error(
            'Tag update was accepted but could not be verified. ' +
            'Reload NOMAD before retrying.'
        );
    }

    holder.archiveData = verified.data;
    holder.workflowStatus = nextStatus;

    return verified;
}
        return {
            captureProcessingHistory,
            preserveProcessingHistory,
            markFilledHolderGrownInNomad,
            setPhysicalHolderWorkflowStatus
        };
    }

    return {createClient};
});
