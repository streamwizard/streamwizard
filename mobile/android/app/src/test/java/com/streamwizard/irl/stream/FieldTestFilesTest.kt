package com.streamwizard.irl.stream

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Test

/** SWIRL-511: field-test files older than 7 days go at app start, nothing else does. */
class FieldTestFilesTest {
    private val files = Files.createTempDirectory("files").toFile()
    private val now = 100L * 24 * 60 * 60 * 1000
    private val old = now - FieldTestFiles.MAX_AGE_MS - 1
    private val fresh = now - FieldTestFiles.MAX_AGE_MS + 60_000

    @After
    fun cleanUp() {
        files.deleteRecursively()
    }

    private fun file(path: String, modified: Long) = File(files, path).apply {
        parentFile.mkdirs()
        writeText("x")
        setLastModified(modified)
    }

    @Test
    fun `deletes old entries in the field-test folders only`() {
        assertEquals(7L * 24 * 60 * 60 * 1000, FieldTestFiles.MAX_AGE_MS)
        val oldTrace = file("frame-traces/location-1.jsonl", old)
        val newTrace = file("frame-traces/frames-2.jsonl", fresh)
        val oldRec = file("stream-recordings/20261201-100000/video.mp4", old)
        val oldCam = file("recordings/20261201-100000/video.hevc", old)
        val diagnostics = file("diagnostics/applog-1.txt", old)
        val other = file("event-log.json", old)

        assertEquals(3, FieldTestFiles.deleteOld(files, now))

        assertFalse(oldTrace.exists())
        assertFalse(oldRec.parentFile.exists())
        assertFalse(oldCam.parentFile.exists())
        assertTrue(newTrace.exists())
        assertTrue("diagnostics has its own cap", diagnostics.exists())
        assertTrue(other.exists())
    }

    @Test
    fun `keeps a recording folder with one recent file and copes with no folders`() {
        val a = file("stream-recordings/20261201-100000/part-01/video.mp4", old)
        val b = file("stream-recordings/20261201-100000/part-02/video.mp4", fresh)
        assertEquals(0, FieldTestFiles.deleteOld(files, now))
        assertTrue(a.exists() && b.exists())
        assertEquals(0, FieldTestFiles.deleteOld(File(files, "missing"), now))
    }
}
