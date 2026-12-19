/* A lab-only X11 client. It makes both browser input and returned frames observable. */
#include <X11/Xlib.h>
#include <X11/keysym.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned long pixel(Display *display, const char *name) {
    int screen = DefaultScreen(display);
    XColor actual, exact;
    if (!XAllocNamedColor(display, DefaultColormap(display, screen), name, &actual, &exact)) {
        fprintf(stderr, "could not allocate X11 color\n");
        exit(1);
    }
    return actual.pixel;
}

static void fill(Display *display, Window win, const char *color, const char *status) {
    XWindowAttributes attr;
    if (!XGetWindowAttributes(display, win, &attr)) exit(1);
    const int w = attr.width, h = attr.height;
    const int x = w / 6, y = h / 5, width = 2 * w / 3, height = 3 * h / 5;
    GC gc = XCreateGC(display, win, 0, NULL);
    XSetWindowBackground(display, win, pixel(display, color));
    XClearWindow(display, win);
    XSetForeground(display, gc, pixel(display, "#101929"));
    XFillRectangle(display, win, gc, x, y, (unsigned int)width, (unsigned int)height);
    XSetForeground(display, gc, pixel(display, "#f5f8ff"));
    XFontStruct *heading = XLoadQueryFont(display, "-*-helvetica-bold-r-*-*-34-*-*-*-*-*-iso8859-1");
    if (heading) XSetFont(display, gc, heading->fid);
    const char *title = "WaaS / Selkies viewer lab";
    XDrawString(display, win, gc, x + width / 10, y + height / 3, title, (int)strlen(title));
    if (heading) XFreeFont(display, heading);
    XFontStruct *detail = XLoadQueryFont(display, "-*-helvetica-medium-r-*-*-24-*-*-*-*-*-iso8859-1");
    if (detail) XSetFont(display, gc, detail->fid);
    const char *subtitle = "Live X11 test desktop";
    XDrawString(display, win, gc, x + width / 10, y + height / 2, subtitle, (int)strlen(subtitle));
    XDrawString(display, win, gc, x + width / 10, y + 2 * height / 3, status, (int)strlen(status));
    if (detail) XFreeFont(display, detail);
    XFreeGC(display, gc);
    XSync(display, False);
}

static int coordinate(const char *text, int low, int high) {
    char *end = NULL;
    errno = 0;
    long n = strtol(text, &end, 10);
    if (errno || !*text || *end || n < low || n > high) {
        fprintf(stderr, "invalid probe region\n");
        exit(2);
    }
    return (int)n;
}

int main(int argc, char **argv) {
    if (argc != 1 && (argc != 7 || strcmp(argv[1], "--region") != 0 ||
            (strcmp(argv[6], "k") != 0 && strcmp(argv[6], "m") != 0))) {
        fprintf(stderr, "usage: display-probe [--region x y width height k|m]\n");
        return 2;
    }
    Display *display = XOpenDisplay(NULL);
    if (!display) {
        fprintf(stderr, "could not open authenticated Xvnc display\n");
        return 1;
    }
    int screen = DefaultScreen(display);
    const int root_w = DisplayWidth(display, screen), root_h = DisplayHeight(display, screen);
    const int x = argc == 1 ? 0 : coordinate(argv[2], 0, root_w - 1);
    const int y = argc == 1 ? 0 : coordinate(argv[3], 0, root_h - 1);
    const int w = argc == 1 ? root_w : coordinate(argv[4], 1, root_w - x);
    const int h = argc == 1 ? root_h : coordinate(argv[5], 1, root_h - y);
    const KeySym key = argc == 1 || strcmp(argv[6], "k") == 0 ? XK_k : XK_m;
    XSetWindowAttributes attrs = {
        .override_redirect = True,
        .event_mask = ButtonPressMask | KeyPressMask,
        .background_pixel = BlackPixel(display, screen),
    };
    Window win = XCreateWindow(display, RootWindow(display, screen), x, y,
                               (unsigned int)w, (unsigned int)h,
                               0, CopyFromParent, InputOutput, CopyFromParent,
                               CWOverrideRedirect | CWEventMask | CWBackPixel, &attrs);
    XMapRaised(display, win);
    fill(display, win, "#183efe", "Waiting for browser input");
    puts("ready");
    fflush(stdout);
    int clicked = 0;
    for (;;) {
        XEvent event;
        XNextEvent(display, &event);
        if (!clicked && event.type == ButtonPress && event.xbutton.button == Button1) {
            XSetInputFocus(display, win, RevertToPointerRoot, CurrentTime);
            clicked = 1;
            fill(display, win, "#e82f30", "Browser click received");
            puts("pointer");
            printf("pointer-root %d %d\n", event.xbutton.x_root, event.xbutton.y_root);
            fflush(stdout);
        } else if (clicked && event.type == KeyPress && XLookupKeysym(&event.xkey, 0) == key) {
            fill(display, win, "#20d548", "Browser click and keystroke received");
            puts("keyboard");
            printf("keyboard-key %s\n", XKeysymToString(key));
            fflush(stdout);
        }
    }
}
