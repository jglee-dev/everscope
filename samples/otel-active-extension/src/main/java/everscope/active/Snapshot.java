package everscope.active;

import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.function.ToLongFunction;

/** Pure selection for one snapshot (no OTel types, so it can be checked on its own). */
final class Snapshot {
  /** Max records per snapshot; the longest-running requests win. */
  static final int CAP = 200;

  private Snapshot() {}

  /** Entries at least `minAgeNanos` old at `now`, oldest start first, at most `cap`. */
  static <T> List<T> pick(Collection<T> all, ToLongFunction<T> startNanos, long now, long minAgeNanos, int cap) {
    return all.stream()
        .filter(e -> now - startNanos.applyAsLong(e) >= minAgeNanos)
        .sorted(Comparator.comparingLong(startNanos))
        .limit(cap)
        .toList();
  }
}
