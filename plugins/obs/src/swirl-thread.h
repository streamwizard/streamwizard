/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Minimal mutex / condition variable / thread for the plugin. Windows:
 * SRWLOCK, CONDITION_VARIABLE and CreateThread (kernel32 only: no
 * libwinpthread, no OBS w32-pthreads.dll). Elsewhere: pthreads.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

typedef SRWLOCK swirl_mutex;
typedef CONDITION_VARIABLE swirl_cond;
typedef HANDLE swirl_thread;
#define SWIRL_MUTEX_INIT SRWLOCK_INIT

static inline void swirl_mutex_init(swirl_mutex *m)
{
	InitializeSRWLock(m);
}
static inline void swirl_mutex_destroy(swirl_mutex *m)
{
	(void)m;
}
static inline void swirl_mutex_lock(swirl_mutex *m)
{
	AcquireSRWLockExclusive(m);
}
static inline void swirl_mutex_unlock(swirl_mutex *m)
{
	ReleaseSRWLockExclusive(m);
}
static inline void swirl_cond_init(swirl_cond *c)
{
	InitializeConditionVariable(c);
}
static inline void swirl_cond_destroy(swirl_cond *c)
{
	(void)c;
}
static inline void swirl_cond_wait(swirl_cond *c, swirl_mutex *m)
{
	SleepConditionVariableSRW(c, m, INFINITE, 0);
}
static inline void swirl_cond_signal(swirl_cond *c)
{
	WakeConditionVariable(c);
}
/* Waits at most timeout_ns (rounded up to whole ms). */
static inline void swirl_cond_timedwait(swirl_cond *c, swirl_mutex *m, uint64_t timeout_ns)
{
	uint64_t ms = (timeout_ns + 999999) / 1000000;
	SleepConditionVariableSRW(c, m, ms > 0x7fffffff ? 0x7fffffff : (DWORD)ms, 0);
}

struct swirl_thread_start {
	void *(*fn)(void *);
	void *arg;
};

static inline DWORD WINAPI swirl_thread_trampoline(LPVOID param)
{
	struct swirl_thread_start *start = param;
	void *(*fn)(void *) = start->fn;
	void *arg = start->arg;
	HeapFree(GetProcessHeap(), 0, start);
	fn(arg);
	return 0;
}

static inline bool swirl_thread_create(swirl_thread *t, void *(*fn)(void *), void *arg)
{
	struct swirl_thread_start *start = HeapAlloc(GetProcessHeap(), 0, sizeof(*start));
	if (!start)
		return false;
	start->fn = fn;
	start->arg = arg;
	*t = CreateThread(NULL, 0, swirl_thread_trampoline, start, 0, NULL);
	if (!*t) {
		HeapFree(GetProcessHeap(), 0, start);
		return false;
	}
	return true;
}

static inline void swirl_thread_join(swirl_thread t)
{
	WaitForSingleObject(t, INFINITE);
	CloseHandle(t);
}

#else
#include <pthread.h>
#include <time.h>

typedef pthread_mutex_t swirl_mutex;
typedef pthread_cond_t swirl_cond;
typedef pthread_t swirl_thread;
#define SWIRL_MUTEX_INIT PTHREAD_MUTEX_INITIALIZER

static inline void swirl_mutex_init(swirl_mutex *m)
{
	pthread_mutex_init(m, NULL);
}
static inline void swirl_mutex_destroy(swirl_mutex *m)
{
	pthread_mutex_destroy(m);
}
static inline void swirl_mutex_lock(swirl_mutex *m)
{
	pthread_mutex_lock(m);
}
static inline void swirl_mutex_unlock(swirl_mutex *m)
{
	pthread_mutex_unlock(m);
}
/* CLOCK_MONOTONIC, so timed waits ignore wall clock steps. */
static inline void swirl_cond_init(swirl_cond *c)
{
	pthread_condattr_t attr;
	pthread_condattr_init(&attr);
	pthread_condattr_setclock(&attr, CLOCK_MONOTONIC);
	pthread_cond_init(c, &attr);
	pthread_condattr_destroy(&attr);
}
static inline void swirl_cond_destroy(swirl_cond *c)
{
	pthread_cond_destroy(c);
}
static inline void swirl_cond_wait(swirl_cond *c, swirl_mutex *m)
{
	pthread_cond_wait(c, m);
}
static inline void swirl_cond_signal(swirl_cond *c)
{
	pthread_cond_signal(c);
}
static inline void swirl_cond_timedwait(swirl_cond *c, swirl_mutex *m, uint64_t timeout_ns)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	uint64_t ns = (uint64_t)ts.tv_nsec + timeout_ns;
	ts.tv_sec += (time_t)(ns / 1000000000ULL);
	ts.tv_nsec = (long)(ns % 1000000000ULL);
	pthread_cond_timedwait(c, m, &ts);
}
static inline bool swirl_thread_create(swirl_thread *t, void *(*fn)(void *), void *arg)
{
	return pthread_create(t, NULL, fn, arg) == 0;
}
static inline void swirl_thread_join(swirl_thread t)
{
	pthread_join(t, NULL);
}
#endif
