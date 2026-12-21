import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CacheDiagnosis, SessionCacheSummary, TraceRecord } from '../types.js';
import { analyzeSessionCache } from './cache-xray.js';

export interface TraceStoreOptions {
  maxTraces?: number;
  recordFile?: string;
}

export class TraceStore extends EventEmitter {
  private readonly maxTraces: number;
  private readonly recordFile?: string;
  private traces: TraceRecord[] = [];
  private indexById = new Map<string, number>();

  constructor(options?: TraceStoreOptions) {
    super();
    this.maxTraces = options?.maxTraces ?? 500;
    this.recordFile = options?.recordFile;
  }

  public add(trace: TraceRecord, options?: { persist?: boolean }): TraceRecord {
    const existingIdx = this.indexById.get(trace.id);
    if (existingIdx !== undefined) {
      this.traces[existingIdx] = trace;
    } else {
      this.traces.push(trace);
      if (this.traces.length > this.maxTraces) {
        this.traces.shift();
      }
      this.rebuildIndex();
    }

    this.emit('trace:complete', trace);

    if (this.recordFile && options?.persist !== false) {
      void this.appendToFile(trace);
    }

    return trace;
  }

  public seed(traces: TraceRecord[]): void {
    this.traces = [];
    this.indexById.clear();
    for (const t of traces) {
      this.traces.push(t);
    }
    if (this.traces.length > this.maxTraces) {
      this.traces = this.traces.slice(-this.maxTraces);
    }
    this.rebuildIndex();
  }

  public get(id: string): TraceRecord | undefined {
    const idx = this.indexById.get(id);
    return idx !== undefined ? this.traces[idx] : undefined;
  }

  public list(): TraceRecord[] {
    return [...this.traces];
  }

  public clear(): void {
    this.traces = [];
    this.indexById.clear();
    this.emit('traces:clear');
  }

  public analyze(): {
    diagnoses: Record<string, CacheDiagnosis>;
    summary: SessionCacheSummary;
  } {
    return analyzeSessionCache(this.traces);
  }

  private rebuildIndex(): void {
    this.indexById.clear();
    for (let i = 0; i < this.traces.length; i += 1) {
      this.indexById.set(this.traces[i].id, i);
    }
  }

  private async appendToFile(trace: TraceRecord): Promise<void> {
    if (!this.recordFile) return;
    try {
      await fs.mkdir(path.dirname(path.resolve(this.recordFile)), { recursive: true });
      await fs.appendFile(this.recordFile, `${JSON.stringify(trace)}\n`, 'utf8');
    } catch {
      // Never break live proxying because of local disk write failure
    }
  }
}
