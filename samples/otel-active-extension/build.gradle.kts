// OTel Java agent extension: reports in-flight SERVER requests as log records (see README "액티브 서비스").
plugins { java }

java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }

repositories { mavenCentral() }

dependencies {
    // The agent supplies these at runtime; the BOM pins the SDK version that agent 2.34.0 bundles.
    compileOnly(platform("io.opentelemetry.instrumentation:opentelemetry-instrumentation-bom:2.34.0"))
    compileOnly("io.opentelemetry:opentelemetry-sdk-extension-autoconfigure-spi")
}

tasks.jar { archiveFileName = "active.jar" }
