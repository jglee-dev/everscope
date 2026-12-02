package sample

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
    // Random latency and errors so X-View has a realistic spread.
    @GetMapping("/orders/{id}")
    fun order(@PathVariable id: Int): Map<String, Any?> {
        Thread.sleep(if (Random.nextInt(20) == 0) Random.nextLong(500, 2000) else Random.nextLong(5, 80))
        if (Random.nextInt(50) == 0) error("random failure")
        return jdbc.queryForMap("SELECT id, name FROM product WHERE id = ?", id % 3 + 1)
    }
}
