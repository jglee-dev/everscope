package everscope.active;

import io.opentelemetry.sdk.autoconfigure.spi.AutoConfigurationCustomizer;
import io.opentelemetry.sdk.autoconfigure.spi.AutoConfigurationCustomizerProvider;

/**
 * Registered through META-INF/services. Settings (env or -D, the SDK maps one to the other):
 * EVERSCOPE_ACTIVE_INTERVAL (seconds, default 5) / everscope.active.interval,
 * EVERSCOPE_ACTIVE_MIN_MS (only requests at least this old, default 0) / everscope.active.min.ms.
 */
public final class ActiveCustomizer implements AutoConfigurationCustomizerProvider {
  @Override
  public void customize(AutoConfigurationCustomizer autoConfiguration) {
    autoConfiguration.addTracerProviderCustomizer(
        (builder, config) ->
            builder.addSpanProcessor(
                new ActiveRequests(
                    Math.max(1, config.getLong("everscope.active.interval", 5)),
                    Math.max(0, config.getLong("everscope.active.min.ms", 0)))));
  }
}
