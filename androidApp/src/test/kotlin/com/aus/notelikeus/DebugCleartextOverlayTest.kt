package com.aus.notelikeus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * QA3-02 guard: the local-HTTP allowance that lets a debug QA APK sign in to a disposable stack
 * must live only in the debug source set and must stay restricted to local QA hosts. The release
 * manifest/build must keep the platform's HTTPS-only default, so this test pins both sides on the
 * committed source files.
 *
 * (Merged manifests are verified separately from Gradle output: debug carries
 * `android:networkSecurityConfig`, release stays byte-identical to the pre-overlay merge.)
 */
class DebugCleartextOverlayTest {

    private val androidNs = "http://schemas.android.com/apk/res/android"

    private fun repoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        while (dir != null) {
            if (File(dir, "settings.gradle.kts").isFile) return dir
            dir = dir.parentFile
        }
        error("Could not locate repository root from ${System.getProperty("user.dir")}")
    }

    private fun androidApp(file: String) = File(repoRoot(), "androidApp/$file")

    private fun parse(file: File): Element =
        DocumentBuilderFactory.newInstance()
            .apply { isNamespaceAware = true }
            .newDocumentBuilder()
            .parse(file)
            .documentElement

    private fun debugManifestFile() = androidApp("src/debug/AndroidManifest.xml")
    private fun debugNetworkConfigFile() = androidApp("src/debug/res/xml/network_security_config.xml")
    private fun mainManifestFile() = androidApp("src/main/AndroidManifest.xml")

    @Test
    fun `debug overlay opts into the QA network security config without allowing blanket cleartext`() {
        val manifest = parse(debugManifestFile())
        val application = manifest.getElementsByTagName("application").item(0) as Element
        assertEquals(
            "@xml/network_security_config",
            application.getAttributeNS(androidNs, "networkSecurityConfig"),
        )
        assertNull(
            "blanket cleartextTraffic=true must not be used; restrict it in network_security_config.xml",
            application.getAttributeNS(androidNs, "usesCleartextTraffic").ifBlank { null },
        )
    }

    @Test
    fun `debug network config allows cleartext only for the local QA hosts`() {
        val config = parse(debugNetworkConfigFile())
        val baseConfigs = config.getElementsByTagName("base-config")
        assertEquals(1, baseConfigs.length)
        assertEquals(
            "false",
            (baseConfigs.item(0) as Element).getAttribute("cleartextTrafficPermitted"),
        )

        val domainConfigs = config.getElementsByTagName("domain-config")
        assertEquals("exactly one cleartext exception block expected", 1, domainConfigs.length)
        val domainConfig = domainConfigs.item(0) as Element
        assertEquals("true", domainConfig.getAttribute("cleartextTrafficPermitted"))

        val domains = domainConfig.getElementsByTagName("domain")
        val allowed = (0 until domains.length).map { (domains.item(it) as Element).textContent.trim() }
        assertEquals(
            listOf("10.0.2.2", "127.0.0.1", "localhost", "192.168.2.174").sorted(),
            allowed.sorted(),
        )
        (0 until domains.length).forEach { index ->
            val element = domains.item(index) as Element
            assertFalse(
                "QA cleartext domains must be exact hosts, not subdomain wildcards",
                element.getAttribute("includeSubdomains").equals("true", ignoreCase = true),
            )
        }
    }

    @Test
    fun `main source set keeps the HTTPS-only default and carries no QA cleartext config`() {
        val mainManifest = mainManifestFile().readText()
        assertFalse(mainManifest.contains("networkSecurityConfig"))
        assertFalse(mainManifest.contains("usesCleartextTraffic"))
        assertFalse(
            "network_security_config.xml must not exist in main",
            androidApp("src/main/res/xml/network_security_config.xml").exists(),
        )
        val mergedRelease = androidApp("src/release/AndroidManifest.xml")
        assertFalse("release source set must not override the manifest", mergedRelease.exists())
        val releaseRes = androidApp("src/release/res/xml/network_security_config.xml")
        assertFalse("release source set must not carry a cleartext config", releaseRes.exists())
        assertTrue(
            "debug overlay must be present only in src/debug",
            debugManifestFile().isFile && debugNetworkConfigFile().isFile,
        )
    }
}
