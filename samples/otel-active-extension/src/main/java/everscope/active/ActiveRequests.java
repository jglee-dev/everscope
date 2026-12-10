package everscope.active;

import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.logs.Logger;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.context.Context;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.trace.ReadWriteSpan;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SpanProcessor;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

/**
 * Tracks SERVER spans (root or remote parent) while they run and, every interval, emits one log record
 * per in-flight request (body "everscope.active"). A snapshot's records share one timestamp; when nothing
 * qualifies a single record without trace_id still reports the instance's total (0 = idle, not silent).
 * Request threads only do a map put/remove; all other work runs on one daemon thread.
 */
final class ActiveRequests implements SpanProcessor {
  static final String BODY = "everscope.active";
  private static final long STACK_AFTER_NANOS = TimeUnit.SECONDS.toNanos(1); // stack walks pause the thread: slow ones only
  private static final int STACK_FRAMES = 15;
  private static final long LEAK_NANOS = TimeUnit.MINUTES.toNanos(10); // span never ended (lost by instrumentation)

  private static final AttributeKey<Long> TOTAL = AttributeKey.longKey("total");
  private static final AttributeKey<String> SPAN_NAME = AttributeKey.stringKey("span_name");
  private static final AttributeKey<String> TRACE_ID = AttributeKey.stringKey("trace_id");
  private static final AttributeKey<String> SPAN_ID = AttributeKey.stringKey("span_id");
  private static final AttributeKey<Long> ELAPSED_MS = AttributeKey.longKey("elapsed_ms");
  private static final AttributeKey<String> THREAD_NAME = AttributeKey.stringKey("thread_name");
  private static final AttributeKey<String> THREAD_STATE = AttributeKey.stringKey("thread_state");
  private static final AttributeKey<String> STACK = AttributeKey.stringKey("stack");

  private record Active(ReadableSpan span, long startNanos, Thread thread) {}

  private final Map<ReadableSpan, Active> active = new ConcurrentHashMap<>();
  private final long minAgeNanos;
  private final ScheduledExecutorService scheduler;
  private volatile Logger logger;

  ActiveRequests(long intervalSeconds, long minAgeMs) {
    this.minAgeNanos = TimeUnit.MILLISECONDS.toNanos(minAgeMs);
    this.scheduler =
        Executors.newSingleThreadScheduledExecutor(
            r -> {
              Thread t = new Thread(r, "everscope-active");
              t.setDaemon(true);
              return t;
            });
    scheduler.scheduleWithFixedDelay(this::tick, intervalSeconds, intervalSeconds, TimeUnit.SECONDS);
  }

  @Override
  public void onStart(Context parentContext, ReadWriteSpan span) {
    SpanContext parent = span.getParentSpanContext();
    if (span.getKind() == SpanKind.SERVER && (!parent.isValid() || parent.isRemote())) {
      active.put(span, new Active(span, System.nanoTime(), Thread.currentThread()));
    }
  }

  @Override
  public boolean isStartRequired() {
    return true;
  }

  @Override
  public void onEnd(ReadableSpan span) {
    active.remove(span);
  }

  @Override
  public boolean isEndRequired() {
    return true;
  }

  private void tick() {
    try {
      long now = System.nanoTime();
      active.values().removeIf(a -> now - a.startNanos() > LEAK_NANOS);
      if (logger == null) {
        // Only after a span has started is the agent's SDK surely the global one (an early get() would pin a no-op).
        if (active.isEmpty()) return;
        logger = GlobalOpenTelemetry.get().getLogsBridge().get("everscope-active");
      }
      Instant at = Instant.now();
      long total = active.size();
      List<Active> picked = Snapshot.pick(active.values(), Active::startNanos, now, minAgeNanos, Snapshot.CAP);
      if (picked.isEmpty()) {
        logger.logRecordBuilder().setTimestamp(at).setBody(BODY).setAttribute(TOTAL, total).emit();
        return;
      }
      for (Active a : picked) {
        long elapsed = now - a.startNanos();
        String state = a.thread().getState().name();
        String stack =
            elapsed >= STACK_AFTER_NANOS
                ? Arrays.stream(a.thread().getStackTrace())
                    .limit(STACK_FRAMES)
                    .map(StackTraceElement::toString)
                    .collect(Collectors.joining("\n"))
                : null;
        // Pooled threads: if the request ended meanwhile, state and stack may belong to the thread's next request.
        if (a.span().hasEnded()) continue;
        SpanContext ctx = a.span().getSpanContext();
        var record =
            logger
                .logRecordBuilder()
                .setTimestamp(at)
                .setBody(BODY)
                .setAttribute(TOTAL, total)
                .setAttribute(SPAN_NAME, a.span().getName()) // read now: HTTP spans get their route name after start
                .setAttribute(TRACE_ID, ctx.getTraceId())
                .setAttribute(SPAN_ID, ctx.getSpanId())
                .setAttribute(ELAPSED_MS, TimeUnit.NANOSECONDS.toMillis(elapsed))
                .setAttribute(THREAD_NAME, a.thread().getName())
                .setAttribute(THREAD_STATE, state);
        if (stack != null) record.setAttribute(STACK, stack);
        record.emit();
      }
    } catch (Throwable t) {
      // Never let a failure kill the scheduler (or reach the app); the next tick tries again.
    }
  }

  @Override
  public CompletableResultCode shutdown() {
    scheduler.shutdownNow();
    active.clear();
    return CompletableResultCode.ofSuccess();
  }
}
