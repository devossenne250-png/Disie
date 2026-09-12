// Shared runtime state (bot <-> dashboard).

const startedAt = Date.now();

const state = {
    online: false,
    botTag: null,
    queue: null,
    cooldowns: null,
    jobs: [], // ring buffer of recent jobs
    lastError: null,
    pushJob(entry) {
        this.jobs.unshift({ ...entry, at: Date.now() });
        if (this.jobs.length > 50) this.jobs.length = 50;
    },
};

function summary() {
    return {
        online: state.online,
        botTag: state.botTag,
        startedAt,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        queueDepth: state.queue ? state.queue.depth : 0,
        busy: state.queue ? state.queue.busy : 0,
        queueStats: state.queue ? state.queue.stats : null,
        lastError: state.lastError,
        recentJobs: state.jobs.slice(0, 15),
    };
}

module.exports = { state, summary, startedAt };
