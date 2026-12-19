#define _POSIX_C_SOURCE 200809L
#include <X11/Xlib.h>
#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { WIDTH = 1920, HEIGHT = 1080, X0 = 32, Y0 = 32, CELL = 14, CELLS = 28 };
static volatile sig_atomic_t stopped;
static void stop(int unused) { (void)unused; stopped = 1; }

static unsigned char crc8(uint16_t id)
{
    unsigned char crc = 0;
    for (int shift = 8; shift >= 0; shift -= 8) {
        crc ^= (unsigned char)(id >> shift);
        for (int bit = 0; bit < 8; ++bit)
            crc = (unsigned char)((crc << 1) ^ ((crc & 128) ? 7 : 0));
    }
    return crc;
}

static unsigned long color(Display *d, int screen, const char *name)
{
    XColor actual, exact;
    if (!XAllocNamedColor(d, DefaultColormap(d, screen), name, &actual, &exact)) {
        fprintf(stderr, "cannot allocate color %s\n", name);
        exit(1);
    }
    return actual.pixel;
}

static void paint(Display *d, Window w, Pixmap back, GC gc, int screen,
                  const unsigned long palette[6], uint16_t id, int motion)
{
    XSetForeground(d, gc, palette[0]);
    XFillRectangle(d, back, gc, 0, 0, WIDTH, HEIGHT);
    if (motion) {
        const int offset = (int)((uint32_t)id * 9U % 96U);
        for (int row = 0; row * 96 < HEIGHT; ++row)
            for (int col = -1; col * 96 < WIDTH; ++col) {
                unsigned int tile = (unsigned int)(row * 73 + col * 137 + 137);
                XSetForeground(d, gc, palette[(tile ^ (tile >> 3)) % 6]);
                XFillRectangle(d, back, gc, col * 96 + offset, row * 96, 95, 95);
            }
    }
    unsigned char crc = crc8(id);
    uint32_t payload = (((uint32_t)id << 8) | crc) | (5U << 24);
    for (int i = 0; i < CELLS; ++i) {
        unsigned long value = ((payload >> (CELLS - 1 - i)) & 1U)
                              ? WhitePixel(d, screen) : BlackPixel(d, screen);
        XSetForeground(d, gc, value);
        XFillRectangle(d, back, gc, X0 + i * CELL, Y0, CELL, CELL);
    }
    XCopyArea(d, back, w, gc, 0, 0, WIDTH, HEIGHT, 0, 0);
    XSync(d, False);
}

static int64_t now_ns(void)
{
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t) != 0) { perror("clock_gettime"); exit(1); }
    return (int64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

int main(int argc, char **argv)
{
    int motion = argc > 1 && strcmp(argv[1], "motion") == 0;
    int latency = argc > 1 && strcmp(argv[1], "latency") == 0;
    int idle = argc > 1 && strcmp(argv[1], "idle") == 0;
    char *end = NULL;
    long hz = (argc == 3 && motion) ? strtol(argv[2], &end, 10) : 60;
    if (!(motion || latency || idle) || (argc > 2 && !(argc == 3 && motion)) ||
        (end && (*end || argv[2] == end)) || hz < 1 || hz > 240) {
        fprintf(stderr, "usage: %s idle|latency|motion [rate 1..240]\n", argv[0]);
        return 2;
    }
    Display *d = XOpenDisplay(NULL);
    if (!d) { fputs("cannot open authenticated X display\n", stderr); return 1; }
    int screen = DefaultScreen(d);
    if (DisplayWidth(d, screen) != WIDTH || DisplayHeight(d, screen) != HEIGHT) {
        fprintf(stderr, "benchmark requires an X11 desktop of exactly %dx%d\n", WIDTH, HEIGHT);
        XCloseDisplay(d);
        return 1;
    }
    signal(SIGINT, stop);
    signal(SIGTERM, stop);
    XSetWindowAttributes attrs = {.override_redirect = True, .event_mask = ButtonPressMask | ExposureMask};
    Window w = XCreateWindow(d, RootWindow(d, screen), 0, 0, WIDTH, HEIGHT, 0,
                             CopyFromParent, InputOutput, CopyFromParent,
                             CWOverrideRedirect | CWEventMask, &attrs);
    XMapRaised(d, w);
    Pixmap back = XCreatePixmap(d, w, WIDTH, HEIGHT, DefaultDepth(d, screen));
    GC gc = XCreateGC(d, w, 0, NULL);
    XSetGraphicsExposures(d, gc, False);
    const char *colors[] = {"#192a42", "#bc8e52", "#267f63", "#a94c59", "#3b6694", "#7764a2"};
    unsigned long palette[6];
    for (int i = 0; i < 6; ++i) palette[i] = color(d, screen, colors[i]);
    uint16_t id = 0;
    unsigned long submitted = 1;
    paint(d, w, back, gc, screen, palette, id, motion);
    fprintf(stderr, "ready mode=%s marker=x%d,y%d,cell%d,cols%d target_hz=%ld\n",
            argv[1], X0, Y0, CELL, CELLS, motion ? hz : 0L);
    const int64_t started = now_ns(), period = 1000000000 / hz;
    int64_t deadline = started + period;
    while (!stopped) {
        while (XPending(d)) {
            XEvent event;
            XNextEvent(d, &event);
            if (event.type == ButtonPress && latency && event.xbutton.button == Button1) {
                paint(d, w, back, gc, screen, palette, ++id, 0);
                ++submitted;
            } else if (event.type == Expose && event.xexpose.count == 0) {
                XCopyArea(d, back, w, gc, 0, 0, WIDTH, HEIGHT, 0, 0);
                XFlush(d);
            }
        }
        int64_t now = now_ns();
        if (motion && now >= deadline) {
            paint(d, w, back, gc, screen, palette, ++id, 1);
            ++submitted;
            deadline += ((now - deadline) / period + 1) * period;
        } else {
            const struct timespec nap = {.tv_nsec = 1000000};
            nanosleep(&nap, NULL);
        }
    }
    fprintf(stderr, "server_submissions=%lu interval_s=%.6f\n", submitted,
            (double)(now_ns() - started) / 1e9);
    XFreeGC(d, gc);
    XFreePixmap(d, back);
    XDestroyWindow(d, w);
    XCloseDisplay(d);
    return 0;
}
