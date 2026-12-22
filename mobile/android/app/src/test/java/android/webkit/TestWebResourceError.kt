package android.webkit

/** WebResourceError's constructor is package-private: a test error has to live in its package (SWIRL-62 tests). */
class TestWebResourceError(private val code: Int) : WebResourceError() {
    override fun getDescription(): CharSequence = "test"

    override fun getErrorCode() = code
}
