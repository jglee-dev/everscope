package sample

import org.slf4j.LoggerFactory
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RestController
import kotlin.random.Random

@SpringBootApplication
class App

fun main(args: Array<String>) {
    runApplication<App>(*args)
}

@RestController
class OrderController(private val jdbc: JdbcTemplate) {
    private val log = LoggerFactory.getLogger(OrderController::class.java)
    private val errorPercent = System.getenv("ERROR_PERCENT")?.toInt() ?: 2
    private val slowPercent = System.getenv("SLOW_PERCENT")?.toInt() ?: 5

    // Random latency and errors so X-View has a realistic spread; logs go to OTel via the Java agent.
    @GetMapping("/orders/{id}")
    fun order(@PathVariable id: Int): Map<String, Any?> {
        val delay = if (Random.nextInt(100) < slowPercent) Random.nextLong(500, 2000) else Random.nextLong(5, 80)
        log.debug("loading order {}", id)
        Thread.sleep(delay)
        if (delay >= 500) log.warn("slow order lookup: id={} took {}ms", id, delay)
        if (Random.nextInt(100) < errorPercent) {
            log.error("order {} failed: random failure", id)
            error("random failure")
        }
        val row = jdbc.queryForMap("SELECT id, name FROM product WHERE id = ?", id % 3 + 1)
        log.info("order {} served product={}", id, row["NAME"])
        return row
    }

    // Report generation: 1-10 s, so the active service screen always has requests in flight (called by loadgen).
    @GetMapping("/reports")
    fun report(): Map<String, Any?> {
        val delay = Random.nextLong(1000, 10_000)
        Thread.sleep(delay)
        return mapOf("tookMs" to delay)
    }
}
