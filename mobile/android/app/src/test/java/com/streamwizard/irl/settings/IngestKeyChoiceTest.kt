package com.streamwizard.irl.settings

import com.streamwizard.irl.net.IngestKey
import com.streamwizard.irl.net.KeysResult
import org.junit.Assert.assertEquals
import org.junit.Test

class IngestKeyChoiceTest {
    private val main = IngestKey("k-1", "Main")
    private val backup = IngestKey("k-2", "Backup")

    @Test
    fun `key status from the account's keys and the saved pick`() {
        assertEquals(KeyStatus.NONE, keyStatus(KeysResult.Success(emptyList()), null))
        assertEquals(KeyStatus.READY, keyStatus(KeysResult.Success(listOf(main)), null))
        assertEquals("stale id, one key: the server uses it", KeyStatus.READY, keyStatus(KeysResult.Success(listOf(main)), "gone"))
        assertEquals(KeyStatus.READY, keyStatus(KeysResult.Success(listOf(main, backup)), "k-2"))
        assertEquals(KeyStatus.PICK, keyStatus(KeysResult.Success(listOf(main, backup)), null))
        assertEquals("stale id, several: pick again", KeyStatus.PICK, keyStatus(KeysResult.Success(listOf(main, backup)), "gone"))
        assertEquals(KeyStatus.UNKNOWN, keyStatus(KeysResult.Failure, "k-1"))
        assertEquals(KeyStatus.UNKNOWN, keyStatus(KeysResult.NotSignedIn, null))
    }
}
