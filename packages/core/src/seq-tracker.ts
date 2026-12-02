// Stream-layer loss: gaps in each drone's snapshot seq (spec 8.3a).
// Over a TCP WebSocket gaps only appear when the bridge itself skips messages.
export class SeqTracker {
  private last = new Map<number, number>(); // drone_id -> last seq
  private total = new Map<number, number>(); // drone_id -> missed so far

  /** Returns how many snapshots were missed just before this one. */
  see(droneId: number, seq: number): number {
    const prev = this.last.get(droneId);
    this.last.set(droneId, seq);
    // First one, or seq went backwards (the bridge restarted): new starting point.
    if (prev === undefined || seq <= prev) return 0;
    const gap = seq - prev - 1;
    this.total.set(droneId, this.missed(droneId) + gap);
    return gap;
  }

  missed(droneId: number): number {
    return this.total.get(droneId) ?? 0;
  }

  /** Call on every new connection: the old seq numbers mean nothing now. */
  reset(): void {
    this.last.clear();
  }
}
