// The test bundle selects one optimization at a time. Normal operation
// executes the untouched JS implementation after a missing/declined result.
export const lab = {
  candidate: undefined, lane: undefined, collect: false, depth: 0,
  reset(lane, candidate, collect = false) {
    this.lane = lane;
    this.candidate = candidate;
    this.collect = collect;
    this.duration = this.calls = this.depth = this.hits = 0;
    candidate?.reset();
  },
  enter() {
    return this.depth++ === 0 ? performance.now() : null;
  },
  leave(start) {
    this.depth--;
    if (start !== null) {
      this.duration += performance.now() - start;
      this.calls++;
    }
  },
};
