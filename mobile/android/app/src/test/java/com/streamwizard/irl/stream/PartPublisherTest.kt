package com.streamwizard.irl.stream

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PartPublisherTest {
    /** Complete parts not in the gallery yet, as saved on the phone. */
    private var saved = emptySet<Long>()
    private val inGallery = mutableListOf<Long>()
    private val deleted = mutableListOf<Long>()

    /** This many tries to publish fail first; every second one with an exception. */
    private var failures = 0

    private fun publisher() = PartPublisher(
        load = { saved },
        save = { saved = it },
        publishRow = { id ->
            assertTrue("marked complete before the gallery is asked", id in saved)
            when {
                failures-- <= 0 -> inGallery.add(id)
                failures % 2 == 0 -> throw IllegalStateException("provider busy")
                else -> false
            }
        },
        deleteRow = deleted::add,
        pause = {},
    )

    @Test
    fun `a gallery that fails for a moment gets the part on a later try`() {
        failures = 2
        publisher().publish(7)
        assertEquals(listOf(7L), inGallery)
        assertTrue(saved.isEmpty())
    }

    @Test
    fun `a complete part the gallery did not take is published at the next start, not deleted`() {
        failures = Int.MAX_VALUE
        assertThrows(IOException::class.java) { publisher().publish(7) }
        assertEquals(setOf(7L), saved)

        failures = 0
        assertEquals(PartPublisher.Settled(published = 1, deleted = 1), publisher().settle(pending = listOf(7, 8)))
        assertEquals(listOf(7L), inGallery)
        assertEquals("only the part that never closed", listOf(8L), deleted)
        assertTrue(saved.isEmpty())
    }

    @Test
    fun `still not taken at the next start it is kept for the one after`() {
        saved = setOf(7)
        failures = Int.MAX_VALUE
        assertEquals(PartPublisher.Settled(published = 0, deleted = 0), publisher().settle(pending = listOf(7)))
        assertEquals(setOf(7L), saved)
        assertTrue(deleted.isEmpty())
    }

    @Test
    fun `a part that is no longer pending is forgotten, one that closed since the start is not`() {
        saved = setOf(7)
        val publisher = publisher()
        failures = Int.MAX_VALUE
        assertThrows(IOException::class.java) { publisher.publish(9) }
        publisher.settle(pending = emptyList())
        assertEquals(setOf(9L), saved)
    }
}
