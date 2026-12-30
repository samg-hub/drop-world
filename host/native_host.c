/* Minimal Android NativeActivity host glue for Drop World.
 *
 * All game logic and rendering is Blood (main.blood). This file only
 * owns the Android lifecycle: window, input queue and the game thread,
 * and forwards touch + frame buffers to the Blood exports.
 *
 * libandroid is dlopen'ed so the same package also links and tests on
 * desktop Linux, where drop_native_on_create is a no-op stub.
 */
#include <stdint.h>
#include <stddef.h>

#ifndef __ANDROID__

void drop_native_on_create(void *activity, void *saved, size_t saved_size) {
    (void)activity;
    (void)saved;
    (void)saved_size;
}

#else

#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* Blood exports (main.blood) */
extern uint64_t drop_game_create(void);
extern void drop_game_destroy(uint64_t handle);
extern void drop_game_touch(uint64_t handle, int32_t id, int32_t x, int32_t y, uint32_t phase, uint32_t w, uint32_t h);
extern uint32_t drop_game_render(uint64_t handle, uint32_t *px, size_t px_len, uint32_t w, uint32_t h, uint32_t stride, uint32_t dt_ms);
extern int blood_thread_enter(void);
extern void blood_thread_leave(void);
extern int blood_last_trap_code(void);

/* Opaque Android types */
typedef struct ANativeActivity ANativeActivity;
typedef struct ANativeWindow ANativeWindow;
typedef struct AInputQueue AInputQueue;
typedef struct AInputEvent AInputEvent;
typedef struct ALooper ALooper;
typedef struct ARect ARect;

typedef struct ANativeActivityCallbacks {
    void (*onStart)(ANativeActivity *);
    void (*onResume)(ANativeActivity *);
    void *(*onSaveInstanceState)(ANativeActivity *, size_t *);
    void (*onPause)(ANativeActivity *);
    void (*onStop)(ANativeActivity *);
    void (*onDestroy)(ANativeActivity *);
    void (*onWindowFocusChanged)(ANativeActivity *, int);
    void (*onNativeWindowCreated)(ANativeActivity *, ANativeWindow *);
    void (*onNativeWindowResized)(ANativeActivity *, ANativeWindow *);
    void (*onNativeWindowRedrawNeeded)(ANativeActivity *, ANativeWindow *);
    void (*onNativeWindowDestroyed)(ANativeActivity *, ANativeWindow *);
    void (*onInputQueueCreated)(ANativeActivity *, AInputQueue *);
    void (*onInputQueueDestroyed)(ANativeActivity *, AInputQueue *);
    void (*onContentRectChanged)(ANativeActivity *, const ARect *);
    void (*onConfigurationChanged)(ANativeActivity *);
    void (*onLowMemory)(ANativeActivity *);
} ANativeActivityCallbacks;

struct ANativeActivity {
    ANativeActivityCallbacks *callbacks;
    void *vm;
    void *env;
    void *clazz;
    const char *internalDataPath;
    const char *externalDataPath;
    int32_t sdkVersion;
    void *instance;
    void *assetManager;
    const char *obbPath;
};

typedef struct ANativeWindow_Buffer {
    int32_t width;
    int32_t height;
    int32_t stride;
    int32_t format;
    void *bits;
    uint32_t reserved[6];
} ANativeWindow_Buffer;

/* libandroid function pointers, resolved with dlsym. */
static int32_t (*p_window_set_geometry)(ANativeWindow *, int32_t, int32_t, int32_t);
static int32_t (*p_window_lock)(ANativeWindow *, ANativeWindow_Buffer *, void *);
static int32_t (*p_window_unlock_post)(ANativeWindow *);
static void (*p_window_acquire)(ANativeWindow *);
static void (*p_window_release)(ANativeWindow *);
static int32_t (*p_window_width)(ANativeWindow *);
static int32_t (*p_window_height)(ANativeWindow *);
static ALooper *(*p_looper_prepare)(int);
static int (*p_looper_poll_once)(int, int *, int *, void **);
static void (*p_queue_attach)(AInputQueue *, ALooper *, int, void *, void *);
static void (*p_queue_detach)(AInputQueue *);
static int32_t (*p_queue_get_event)(AInputQueue *, AInputEvent **);
static int32_t (*p_queue_pre_dispatch)(AInputQueue *, AInputEvent *);
static void (*p_queue_finish)(AInputQueue *, AInputEvent *, int);
static int32_t (*p_event_type)(const AInputEvent *);
static int32_t (*p_motion_action)(const AInputEvent *);
static float (*p_motion_x)(const AInputEvent *, size_t);
static float (*p_motion_y)(const AInputEvent *, size_t);
static size_t (*p_motion_count)(const AInputEvent *);
static int32_t (*p_motion_pointer_id)(const AInputEvent *, size_t);
static int (*p_log_print)(int, const char *, const char *, ...);

#define LOGI(...) do { if (p_log_print) p_log_print(4, "DropWorld", __VA_ARGS__); } while (0)
#define LOGE(...) do { if (p_log_print) p_log_print(6, "DropWorld", __VA_ARGS__); } while (0)

static int load_android(void) {
    void *lib = dlopen("libandroid.so", RTLD_NOW | RTLD_GLOBAL);
    if (!lib) return 0;
    void *log_lib = dlopen("liblog.so", RTLD_NOW | RTLD_GLOBAL);
    if (log_lib) p_log_print = (void *)dlsym(log_lib, "__android_log_print");
#define SYM(dst, name) do { dst = (void *)dlsym(lib, name); if (!dst) return 0; } while (0)
    SYM(p_window_set_geometry, "ANativeWindow_setBuffersGeometry");
    SYM(p_window_lock, "ANativeWindow_lock");
    SYM(p_window_unlock_post, "ANativeWindow_unlockAndPost");
    SYM(p_window_acquire, "ANativeWindow_acquire");
    SYM(p_window_release, "ANativeWindow_release");
    SYM(p_window_width, "ANativeWindow_getWidth");
    SYM(p_window_height, "ANativeWindow_getHeight");
    SYM(p_looper_prepare, "ALooper_prepare");
    SYM(p_looper_poll_once, "ALooper_pollOnce");
    SYM(p_queue_attach, "AInputQueue_attachLooper");
    SYM(p_queue_detach, "AInputQueue_detachLooper");
    SYM(p_queue_get_event, "AInputQueue_getEvent");
    SYM(p_queue_pre_dispatch, "AInputQueue_preDispatchEvent");
    SYM(p_queue_finish, "AInputQueue_finishEvent");
    SYM(p_event_type, "AInputEvent_getType");
    SYM(p_motion_action, "AMotionEvent_getAction");
    SYM(p_motion_x, "AMotionEvent_getX");
    SYM(p_motion_y, "AMotionEvent_getY");
    SYM(p_motion_count, "AMotionEvent_getPointerCount");
    SYM(p_motion_pointer_id, "AMotionEvent_getPointerId");
#undef SYM
    return 1;
}

typedef struct State {
    pthread_mutex_t mutex;
    pthread_t thread;
    ANativeWindow *window;
    AInputQueue *queue;
    int destroy;
    int started;
} State;

static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static void *game_thread(void *arg) {
    State *s = (State *)arg;
    blood_thread_enter();
    uint64_t game = drop_game_create();
    ALooper *looper = p_looper_prepare(0);
    AInputQueue *attached = NULL;
    int64_t last = now_ms();
    LOGI("game thread started, handle=%llu", (unsigned long long)game);

    for (;;) {
        pthread_mutex_lock(&s->mutex);
        int destroy = s->destroy;
        ANativeWindow *window = s->window;
        AInputQueue *queue = s->queue;
        if (window) p_window_acquire(window);
        pthread_mutex_unlock(&s->mutex);
        if (destroy) {
            if (window) p_window_release(window);
            break;
        }

        if (queue != attached) {
            if (attached) p_queue_detach(attached);
            attached = queue;
            if (attached && looper) p_queue_attach(attached, looper, 1, NULL, NULL);
        }

        int ident = p_looper_poll_once(window ? 0 : 100, NULL, NULL, NULL);
        if (ident == 1 && attached) {
            AInputEvent *event = NULL;
            while (p_queue_get_event(attached, &event) >= 0) {
                if (p_queue_pre_dispatch(attached, event)) continue;
                int handled = 0;
                if (p_event_type(event) == 2 /* AINPUT_EVENT_TYPE_MOTION */) {
                    int32_t raw = p_motion_action(event);
                    int32_t action = raw & 0xff;
                    size_t index = (size_t)((raw >> 8) & 0xff);
                    uint32_t w = window ? (uint32_t)p_window_width(window) : 0;
                    uint32_t h = window ? (uint32_t)p_window_height(window) : 0;
                    if (action == 2 /* MOVE: report every pointer */) {
                        size_t count = p_motion_count(event);
                        for (size_t i = 0; i < count; i++) {
                            drop_game_touch(game, p_motion_pointer_id(event, i),
                                            (int32_t)p_motion_x(event, i),
                                            (int32_t)p_motion_y(event, i), 2, w, h);
                        }
                        handled = 1;
                    } else if (action == 0 || action == 5 /* DOWN / POINTER_DOWN */) {
                        drop_game_touch(game, p_motion_pointer_id(event, index),
                                        (int32_t)p_motion_x(event, index),
                                        (int32_t)p_motion_y(event, index), 1, w, h);
                        handled = 1;
                    } else if (action == 1 || action == 6 /* UP / POINTER_UP */) {
                        drop_game_touch(game, p_motion_pointer_id(event, index),
                                        (int32_t)p_motion_x(event, index),
                                        (int32_t)p_motion_y(event, index), 0, w, h);
                        handled = 1;
                    } else if (action == 3 /* CANCEL: release all */) {
                        size_t count = p_motion_count(event);
                        for (size_t i = 0; i < count; i++) {
                            drop_game_touch(game, p_motion_pointer_id(event, i), 0, 0, 0, w, h);
                        }
                        handled = 1;
                    }
                }
                p_queue_finish(attached, event, handled);
            }
        }

        if (window) {
            int64_t frame_start = now_ms();
            uint32_t dt = (uint32_t)(frame_start - last);
            if (dt == 0) dt = 1;
            if (dt > 50) dt = 50;
            last = frame_start;
            p_window_set_geometry(window, 0, 0, 1 /* WINDOW_FORMAT_RGBA_8888 */);
            ANativeWindow_Buffer buffer;
            memset(&buffer, 0, sizeof(buffer));
            if (p_window_lock(window, &buffer, NULL) == 0 && buffer.bits) {
                uint32_t ok = drop_game_render(
                    game, (uint32_t *)buffer.bits,
                    (size_t)buffer.stride * (size_t)buffer.height,
                    (uint32_t)buffer.width, (uint32_t)buffer.height,
                    (uint32_t)buffer.stride, dt);
                if (!ok) LOGE("blood trap code=%d", blood_last_trap_code());
                p_window_unlock_post(window);
            }
            p_window_release(window);
            int64_t elapsed = now_ms() - frame_start;
            if (elapsed < 16) usleep((useconds_t)(16 - elapsed) * 1000);
        }
    }

    if (attached) p_queue_detach(attached);
    drop_game_destroy(game);
    blood_thread_leave();
    LOGI("game thread stopped");
    return NULL;
}

static void on_window_created(ANativeActivity *activity, ANativeWindow *window) {
    State *s = (State *)activity->instance;
    pthread_mutex_lock(&s->mutex);
    s->window = window;
    pthread_mutex_unlock(&s->mutex);
}

static void on_window_destroyed(ANativeActivity *activity, ANativeWindow *window) {
    State *s = (State *)activity->instance;
    pthread_mutex_lock(&s->mutex);
    if (s->window == window) s->window = NULL;
    pthread_mutex_unlock(&s->mutex);
}

static void on_queue_created(ANativeActivity *activity, AInputQueue *queue) {
    State *s = (State *)activity->instance;
    pthread_mutex_lock(&s->mutex);
    s->queue = queue;
    pthread_mutex_unlock(&s->mutex);
}

static void on_queue_destroyed(ANativeActivity *activity, AInputQueue *queue) {
    State *s = (State *)activity->instance;
    pthread_mutex_lock(&s->mutex);
    if (s->queue == queue) s->queue = NULL;
    pthread_mutex_unlock(&s->mutex);
}

static void on_destroy(ANativeActivity *activity) {
    State *s = (State *)activity->instance;
    if (!s) return;
    pthread_mutex_lock(&s->mutex);
    s->destroy = 1;
    s->window = NULL;
    s->queue = NULL;
    int started = s->started;
    pthread_mutex_unlock(&s->mutex);
    if (started) pthread_join(s->thread, NULL);
    pthread_mutex_destroy(&s->mutex);
    free(s);
    activity->instance = NULL;
}

void drop_native_on_create(ANativeActivity *activity, void *saved, size_t saved_size) {
    (void)saved;
    (void)saved_size;
    if (!load_android()) return;
    State *s = (State *)calloc(1, sizeof(State));
    if (!s) return;
    pthread_mutex_init(&s->mutex, NULL);
    activity->instance = s;
    activity->callbacks->onDestroy = on_destroy;
    activity->callbacks->onNativeWindowCreated = on_window_created;
    activity->callbacks->onNativeWindowDestroyed = on_window_destroyed;
    activity->callbacks->onInputQueueCreated = on_queue_created;
    activity->callbacks->onInputQueueDestroyed = on_queue_destroyed;
    if (pthread_create(&s->thread, NULL, game_thread, s) == 0) {
        s->started = 1;
    } else {
        LOGE("pthread_create failed");
    }
    LOGI("Drop World created");
}

#endif
