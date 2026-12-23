package com.moss.server

import io.ktor.client.request.header
import io.ktor.client.request.options
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CorsTest : ApiTest() {

    private suspend fun io.ktor.server.testing.ApplicationTestBuilder.preflight(origin: String) =
        client().options("/boards/b-x/share") {
            header(HttpHeaders.Origin, origin)
            header(HttpHeaders.AccessControlRequestMethod, "POST")
            header(HttpHeaders.AccessControlRequestHeaders, "authorization,content-type")
        }

    @Test
    fun allowedOriginPreflightGetsCorsHeaders() = app {
        val res = preflight("http://localhost:3000")
        assertEquals(HttpStatusCode.OK, res.status)
        assertEquals("http://localhost:3000", res.headers[HttpHeaders.AccessControlAllowOrigin])
        // Ktor lists only non-simple methods; GET/POST are implied.
        assertTrue(res.headers[HttpHeaders.AccessControlAllowMethods].orEmpty().contains("DELETE"))
        assertTrue(res.headers[HttpHeaders.AccessControlAllowHeaders].orEmpty().contains("Authorization", ignoreCase = true))
        assertNull(res.headers[HttpHeaders.AccessControlAllowCredentials])
    }

    @Test
    fun otherOriginGetsNoCorsHeaders() = app {
        val res = preflight("http://evil.example")
        assertNull(res.headers[HttpHeaders.AccessControlAllowOrigin])
    }

    @Test
    fun allowedOriginsComeFromEnvWithoutWildcards() {
        assertEquals(listOf("http://localhost:3000"), AppConfig.parseAllowedOrigins(null))
        assertEquals(
            listOf("https://a.example", "http://localhost:3001"),
            AppConfig.parseAllowedOrigins(" https://a.example ,http://localhost:3001"),
        )
        assertFailsWith<IllegalArgumentException> { AppConfig.parseAllowedOrigins("*") }
        assertFailsWith<IllegalArgumentException> { AppConfig.parseAllowedOrigins("https://*.example") }
    }
}

/** 웹 주소가 둘인 동안: 두 주소를 모두 받고 다른 주소는 거절한다. */
class TwoOriginCorsTest : ApiTest() {
    private val origins = listOf("https://old.example", "https://new.example")
    override val config = AppConfig(jwtSecret = "test-secret", filesDir = filesDir.toString(), allowedOrigins = origins)

    @Test
    fun bothWebAddressesAreAllowedAndOthersAreNot() = app {
        suspend fun allowed(origin: String) = client().options("/me/boards") {
            header(HttpHeaders.Origin, origin)
            header(HttpHeaders.AccessControlRequestMethod, "GET")
            header(HttpHeaders.AccessControlRequestHeaders, "authorization")
        }.headers[HttpHeaders.AccessControlAllowOrigin]
        for (origin in origins) assertEquals(origin, allowed(origin))
        assertNull(allowed("https://evil.example"))
        assertNull(allowed("http://new.example"))
        assertNull(allowed("https://new.example.evil.example"))
    }
}
