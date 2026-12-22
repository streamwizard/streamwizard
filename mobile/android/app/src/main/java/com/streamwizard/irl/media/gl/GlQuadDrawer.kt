package com.streamwizard.irl.media.gl

import android.opengl.GLES11Ext
import android.opengl.GLES20
import com.streamwizard.irl.media.camera.VideoSize
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The GL stage's one program (SWIRL-113): draws a camera texture through its transform matrix onto
 * a quad. Several quads per frame since PiP (SWIRL-347). GL thread only, with the context current.
 */
internal class GlQuadDrawer {
    private val program = buildProgram()
    private val vertices = ByteBuffer.allocateDirect(16 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
    private val uCentre = GLES20.glGetUniformLocation(program, "uCentre")
    private val uHalf = GLES20.glGetUniformLocation(program, "uHalf")
    private val uRot = GLES20.glGetUniformLocation(program, "uRot")
    private val uRadius = GLES20.glGetUniformLocation(program, "uRadius")
    private val uBorder = GLES20.glGetUniformLocation(program, "uBorder")
    private val uBorderColor = GLES20.glGetUniformLocation(program, "uBorderColor")
    private val uOpacity = GLES20.glGetUniformLocation(program, "uOpacity")

    /**
     * [texture] through [matrix] onto [quad] ([pipQuad]: x, y, u, v per corner) in an output of
     * [size]; with a [mask] (SWIRL-514) cut to its shape, bordered and faded, blended over what
     * is drawn (premultiplied, as the overlay page). No mask: a plain quad, the mask branch skipped.
     */
    fun draw(texture: Int, matrix: FloatArray, quad: FloatArray, size: VideoSize, mask: PipMask? = null) {
        vertices.clear()
        vertices.put(quad)
        GLES20.glViewport(0, 0, size.width, size.height)
        GLES20.glUseProgram(program)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture)
        if (mask == null) {
            GLES20.glUniform2f(uHalf, 0f, 0f)
        } else {
            GLES20.glUniform2f(uCentre, mask.cx, mask.cy)
            GLES20.glUniform2f(uHalf, mask.halfW, mask.halfH)
            GLES20.glUniform2f(uRot, mask.cos, mask.sin)
            GLES20.glUniform1f(uRadius, mask.radius)
            GLES20.glUniform1f(uBorder, mask.border)
            val c = mask.argb
            GLES20.glUniform4f(uBorderColor, (c shr 16 and 0xFF) / 255f, (c shr 8 and 0xFF) / 255f, (c and 0xFF) / 255f, (c shr 24 and 0xFF) / 255f)
            GLES20.glUniform1f(uOpacity, mask.opacity)
        }
        GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(program, "uTex"), 1, false, matrix, 0)
        val pos = GLES20.glGetAttribLocation(program, "aPos")
        GLES20.glEnableVertexAttribArray(pos)
        GLES20.glVertexAttribPointer(pos, 2, GLES20.GL_FLOAT, false, 16, vertices.position(0))
        val uv = GLES20.glGetAttribLocation(program, "aUv")
        GLES20.glEnableVertexAttribArray(uv)
        GLES20.glVertexAttribPointer(uv, 2, GLES20.GL_FLOAT, false, 16, vertices.position(2))
        if (mask == null) {
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
            return
        }
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA)
        try {
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        } finally {
            GLES20.glDisable(GLES20.GL_BLEND)
        }
    }

    fun release() = GLES20.glDeleteProgram(program)

    private fun buildProgram(): Int {
        val p = GLES20.glCreateProgram()
        GLES20.glAttachShader(p, shader(GLES20.GL_VERTEX_SHADER, VERTEX))
        GLES20.glAttachShader(p, shader(GLES20.GL_FRAGMENT_SHADER, FRAGMENT))
        GLES20.glLinkProgram(p)
        val ok = IntArray(1)
        GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0)
        check(ok[0] != 0) { "link: ${GLES20.glGetProgramInfoLog(p)}" }
        return p
    }

    private fun shader(type: Int, source: String): Int {
        val s = GLES20.glCreateShader(type)
        GLES20.glShaderSource(s, source)
        GLES20.glCompileShader(s)
        val ok = IntArray(1)
        GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, ok, 0)
        check(ok[0] != 0) { "compile: ${GLES20.glGetShaderInfoLog(s)}" }
        return s
    }

    private companion object {
        const val VERTEX = """
            attribute vec4 aPos;
            attribute vec4 aUv;
            uniform mat4 uTex;
            varying vec2 vUv;
            void main() {
                gl_Position = aPos;
                vUv = (uTex * aUv).xy;
            }
        """
        const val FRAGMENT = """
            #extension GL_OES_EGL_image_external : require
            precision highp float;
            varying vec2 vUv;
            uniform samplerExternalOES uFrame;
            // SWIRL-514 mask, in output pixels; uHalf.x 0: none (a uniform branch, no cost per pixel).
            uniform vec2 uCentre;
            uniform vec2 uHalf;
            uniform vec2 uRot;
            uniform float uRadius;
            uniform float uBorder;
            uniform vec4 uBorderColor;
            uniform float uOpacity;
            void main() {
                vec4 c = texture2D(uFrame, vUv);
                if (uHalf.x > 0.0) {
                    vec2 d = gl_FragCoord.xy - uCentre;
                    d = vec2(d.x * uRot.x - d.y * uRot.y, d.x * uRot.y + d.y * uRot.x);
                    // Signed distance to the rounded rectangle's edge, negative inside.
                    vec2 q = abs(d) - uHalf + uRadius;
                    float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;
                    if (uBorder > 0.0) c = mix(uBorderColor, c, clamp(-dist - uBorder + 0.5, 0.0, 1.0));
                    float a = clamp(0.5 - dist, 0.0, 1.0) * uOpacity * c.a;
                    c = vec4(c.rgb * a, a);
                }
                gl_FragColor = c;
            }
        """
    }
}
