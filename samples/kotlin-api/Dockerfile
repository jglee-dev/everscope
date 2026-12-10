FROM gradle:9.9.3-jdk21 AS build
WORKDIR /app
COPY . .
RUN gradle bootJar --no-daemon -q

# everscope agent extension (in-flight requests), from the `active-extension` build context (docker-compose.yml).
FROM gradle:9.9.3-jdk21 AS ext
WORKDIR /ext
COPY --from=active-extension . .
RUN gradle jar --no-daemon -q

FROM eclipse-temurin:21-jre
ADD https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/download/v2.34.0/opentelemetry-javaagent.jar /otel/agent.jar
COPY --from=ext /ext/build/libs/active.jar /otel/active.jar
COPY --from=build /app/build/libs/*.jar /app.jar
ENTRYPOINT ["java", "-javaagent:/otel/agent.jar", "-Dotel.javaagent.extensions=/otel/active.jar", "-jar", "/app.jar"]
