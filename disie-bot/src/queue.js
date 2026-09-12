// Single-worker job queue: deobfuscation is CPU-bound (AST passes + Luau VM),
// so jobs run one at a time; everyone else gets a queue position.

class JobQueue {
    constructor(concurrency = 1) {
        this.concurrency = concurrency;
        this.active = 0;
        this.waiting = [];
        this.stats = { processed: 0, failed: 0, totalBytes: 0, totalMs: 0 };
    }

    /**
     * @returns {{ job: object, position: () => number, done: Promise<any> }}
     * Call position() for the current queue slot (0 = already running).
     */
    enqueue(fn) {
        const job = { handle: {}, enqueuedAt: Date.now() };
        job.done = new Promise((resolve, reject) => {
            job.resolve = resolve;
            job.reject = reject;
        });
        this.waiting.push(job);
        this._drain();
        return {
            job,
            position: () => (this.active && this.waiting.includes(job) ? this.waiting.indexOf(job) + 1 : this.waiting.includes(job) ? 1 : 0),
            done: job.done,
        };
    }

    _drain() {
        while (this.active < this.concurrency && this.waiting.length) {
            const job = this.waiting.shift();
            this.active++;
            (async () => {
                try {
                    const value = await job.fn();
                    this.stats.processed++;
                    job.resolve(value);
                } catch (err) {
                    this.stats.failed++;
                    job.reject(err);
                } finally {
                    this.active--;
                    this._drain();
                }
            })();
        }
    }

    positionOf(job) {
        const idx = this.waiting.indexOf(job);
        return idx === -1 ? 0 : idx + 1;
    }

    get depth() {
        return this.waiting.length;
    }

    get busy() {
        return this.active;
    }
}

/** per-user cooldown helper (premium bypasses) */
class Cooldowns {
    constructor(defaultMs = 30_000) {
        this.defaultMs = defaultMs;
        this.map = new Map();
    }

    check(userId, premium = false) {
        if (premium) return 0;
        const until = this.map.get(userId) || 0;
        const left = until - Date.now();
        return left > 0 ? left : 0;
    }

    hit(userId, ms = this.defaultMs) {
        this.map.set(userId, Date.now() + ms);
    }
}

module.exports = { JobQueue, Cooldowns };
