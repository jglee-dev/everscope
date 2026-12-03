FROM gradle:9.9.3-jdk21 AS build
WORKDIR /app
COPY . .
RUN gradle bootJar --no-daemon -q

FROM eclipse-temurin:21-jre
ADD https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/download/v2.34.0/opentelemetry-javaagent.jar /otel/agent.jar
COPY --from=build /app/build/libs/*.jar /app.jar
ENTRYPOINT ["java", "-javaagent:/otel/agent.jar", "-jar", "/app.jar"]
