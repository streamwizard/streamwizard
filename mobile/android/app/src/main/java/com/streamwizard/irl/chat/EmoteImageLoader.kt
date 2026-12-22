package com.streamwizard.irl.chat

import android.content.Context
import android.os.Build
import android.util.Log
import coil3.ImageLoader
import coil3.EventListener
import coil3.disk.DiskCache
import coil3.gif.AnimatedImageDecoder
import coil3.gif.GifDecoder
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.ErrorResult
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.serviceLoaderEnabled
import okhttp3.OkHttpClient
import okio.Path.Companion.toOkioPath

/**
 * Coil's image loader for chat emotes (SWIRL-364), on the app's [client] so there is one connection
 * pool. Memory and disk cache: a repeated emote is not fetched again. [debug]: one log line per
 * image with where it came from (MEMORY_CACHE, MEMORY, DISK or NETWORK) and its public URL.
 */
fun emoteImageLoader(context: Context, client: OkHttpClient, debug: Boolean): ImageLoader =
    ImageLoader.Builder(context)
        // No service loader: it would add a second OkHttp fetcher with its own client.
        .serviceLoaderEnabled(false)
        .components {
            add(OkHttpNetworkFetcherFactory(callFactory = { client }))
            // Animated emotes and chat GIFs (SWIRL-432). Below API 28 only GIFs move; animated WebP shows its first frame.
            add(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) AnimatedImageDecoder.Factory() else GifDecoder.Factory())
        }
        .memoryCache { MemoryCache.Builder().maxSizePercent(context, MEMORY_PERCENT).build() }
        .diskCache { DiskCache.Builder().directory(context.cacheDir.resolve("emotes").toOkioPath()).maxSizeBytes(DISK_BYTES).build() }
        .apply { if (debug) eventListener(EmoteLog) }
        .build()

/** Only the image URL and the outcome: never chat text or a token. */
private object EmoteLog : EventListener() {
    override fun onSuccess(request: ImageRequest, result: SuccessResult) {
        Log.i(TAG, "emote ${result.dataSource} ${request.data}")
    }

    override fun onError(request: ImageRequest, result: ErrorResult) {
        Log.i(TAG, "emote ERROR ${result.throwable.javaClass.simpleName} ${request.data}")
    }

    private const val TAG = "SwirlEmotes"
}

private const val MEMORY_PERCENT = 0.05
private const val DISK_BYTES = 20L * 1024 * 1024
