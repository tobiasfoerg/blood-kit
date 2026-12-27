// Headless process-local fixture for the Glass AppKit subscription bridge.
//
// Nothing here opens a window, activates the app, writes user defaults, or
// posts distributed notifications. It only posts the documented local
// notifications into this process, changes `NSApp.appearance` in this process
// (restored by the test), and injects controlled observer failures so the
// rollback paths can be exercised deterministically.
#if !__has_feature(objc_arc)
#error "fixture requires -fobjc-arc"
#endif

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>
#import <fcntl.h>
#import <objc/runtime.h>
#import <stdint.h>
#import <unistd.h>

typedef void (*GlassFixtureSelectorAddImp)(id, SEL, id, SEL, NSNotificationName, id);
typedef void (*GlassFixtureKVOImp)(id, SEL, id, NSString *, NSKeyValueObservingOptions, void *);
typedef int32_t (*GlassFixtureOffmainCallback)(void);
typedef void (*GlassFixtureSignalImp)(id, SEL, id);
typedef void (*GlassFixtureObserveImp)(id, SEL, NSString *, id, NSDictionary *, void *);

static bool g_fixture_hooks_installed = false;
static NSMutableArray *g_fixture_captured = nil;
static int32_t g_fixture_add_countdown = 0;
static int32_t g_fixture_fail_kvo_next = 0;
static int32_t g_fixture_fired_workspace = 0;
static int32_t g_fixture_fired_system = 0;
static int32_t g_fixture_fired_theme = 0;
static NSAppearance *g_fixture_saved_appearance = nil;
static bool g_fixture_saved_appearance_set = false;
static GlassFixtureSignalImp g_fixture_signal_original = NULL;
static GlassFixtureObserveImp g_fixture_observe_original = NULL;

static void glass_fixture_signal_imp(id self, SEL selector, id notification) {
    if (NSThread.isMainThread && [notification isKindOfClass:[NSNotification class]]) {
        NSNotificationName name = [(NSNotification *)notification name];
        if ([name isEqualToString:NSSystemColorsDidChangeNotification]) g_fixture_fired_system += 1;
        if ([name isEqualToString:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification]) g_fixture_fired_workspace += 1;
    }
    if (g_fixture_signal_original != NULL) g_fixture_signal_original(self, selector, notification);
}

static void glass_fixture_observe_imp(id self, SEL selector, NSString *keyPath, id object, NSDictionary *change, void *context) {
    if (NSThread.isMainThread && [keyPath isEqualToString:@"appearance"]) g_fixture_fired_theme += 1;
    if (g_fixture_observe_original != NULL) g_fixture_observe_original(self, selector, keyPath, object, change, context);
}

static void glass_fixture_instrument_observer(id observer, SEL selector) {
    Method method = class_getInstanceMethod(object_getClass(observer), selector);
    if (method == NULL) return;
    if (selector == sel_registerName("glassSignal:") && g_fixture_signal_original == NULL) {
        g_fixture_signal_original = (GlassFixtureSignalImp)method_getImplementation(method);
        method_setImplementation(method, (IMP)glass_fixture_signal_imp);
    } else if (selector == sel_registerName("observeValueForKeyPath:ofObject:change:context:") &&
               g_fixture_observe_original == NULL) {
        g_fixture_observe_original = (GlassFixtureObserveImp)method_getImplementation(method);
        method_setImplementation(method, (IMP)glass_fixture_observe_imp);
    }
}

// Change only the getters in this test process. Mode 1 supplies colors,
// mode 2 also inverts Reduce Motion, mode 3 fails a synchronous snapshot,
// modes 4 and 5 throw once in the accent and highlight getters respectively,
// mode 6 returns a color that throws during conversion.
// Restore the original implementations on exit, including on early returns.
static IMP originalAccent, originalHighlight, originalMotion;
static int32_t sampleMode;

@interface GlassFixtureThrowingColor : NSColor
@end
@implementation GlassFixtureThrowingColor
- (NSColor *)colorUsingColorSpace:(NSColorSpace *)space {
    sampleMode = 1;
    [NSException raise:@"GlassFixtureConversionFailure" format:@"injected conversion failure"];
    return nil;
}
@end

static NSColor *fixture_color(id self, SEL selector) {
    (void)self;
    if (sampleMode == 6 && selector == @selector(controlAccentColor)) {
        return [GlassFixtureThrowingColor new];
    }
    if ((sampleMode == 4 && selector == @selector(controlAccentColor)) ||
        (sampleMode == 5 && selector == @selector(selectedTextBackgroundColor))) {
        // Later AppKit colors may themselves consult controlAccentColor.
        sampleMode = 1;
        [NSException raise:@"GlassFixtureColorFailure" format:@"injected color failure"];
    }
    return selector == @selector(controlAccentColor)
        ? [NSColor colorWithSRGBRed:0.2 green:0.4 blue:0.6 alpha:1.0]
        : [NSColor colorWithSRGBRed:0.8 green:0.6 blue:0.4 alpha:1.0];
}

static BOOL fixture_motion(id self, SEL selector) {
    if (sampleMode == 3) [NSException raise:@"GlassFixtureReadFailure" format:@"injected read failure"];
    BOOL value = ((BOOL (*)(id, SEL))originalMotion)(self, selector);
    return sampleMode == 2 ? !value : value;
}

int32_t glass_fixture_sample_mode(int32_t mode) {
    Method accent = class_getClassMethod(NSColor.class, @selector(controlAccentColor));
    Method highlight = class_getClassMethod(NSColor.class, @selector(selectedTextBackgroundColor));
    Method motion = class_getInstanceMethod(NSWorkspace.class, @selector(accessibilityDisplayShouldReduceMotion));
    if (!accent || !highlight || !motion || !NSThread.isMainThread) return 0;
    if (!sampleMode && mode) {
        originalAccent = method_setImplementation(accent, (IMP)fixture_color);
        originalHighlight = method_setImplementation(highlight, (IMP)fixture_color);
        originalMotion = method_setImplementation(motion, (IMP)fixture_motion);
    } else if (sampleMode && !mode) {
        method_setImplementation(accent, originalAccent);
        method_setImplementation(highlight, originalHighlight);
        method_setImplementation(motion, originalMotion);
    }
    sampleMode = mode;
    return 1;
}

static bool glass_fixture_is_glass_name(NSNotificationName name) {
    if (name == nil) return false;
    return [name isEqualToString:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification]
        || [name isEqualToString:NSSystemColorsDidChangeNotification]
        || [name isEqualToString:@"AppleInterfaceThemeChangedNotification"];
}

static Method failingGetter;
static IMP originalGetter;

static id fixture_lookup_failure(id self, SEL selector) {
    if (!NSThread.isMainThread) return ((id (*)(id, SEL))originalGetter)(self, selector);
    [NSException raise:@"GlassFixtureLookupFailure" format:@"injected lookup failure"];
    return nil;
}

int32_t glass_fixture_fail_lookup(int32_t mode) {
    if (!NSThread.isMainThread) return 0;
    if (failingGetter) {
        method_setImplementation(failingGetter, originalGetter);
        failingGetter = NULL;
    }
    if (!mode) return 1;
    failingGetter = mode == 1
        ? class_getClassMethod(NSApplication.class, @selector(sharedApplication))
        : class_getInstanceMethod(NSWorkspace.class, @selector(notificationCenter));
    if (!failingGetter) return 0;
    originalGetter = method_getImplementation(failingGetter);
    method_setImplementation(failingGetter, (IMP)fixture_lookup_failure);
    return 1;
}

static void glass_fixture_install_selector_hook(Method method) {
    GlassFixtureSelectorAddImp original = (GlassFixtureSelectorAddImp)method_getImplementation(method);
    id hook = ^(id self, id observer, SEL aSelector, NSNotificationName name, id object) {
        // AppKit registers its own observers for these names. A center can
        // also forward the same registration to its superclass.
        static _Thread_local bool forwarding;
        if (forwarding || aSelector != sel_registerName("glassSignal:") ||
            object_getClass(observer) != objc_getClass("GlassMacWatcher") ||
            !glass_fixture_is_glass_name(name) || g_fixture_captured == nil) {
            original(self, @selector(addObserver:selector:name:object:), observer, aSelector, name, object);
            return;
        }
        if (observer != nil && aSelector != NULL) {
            glass_fixture_instrument_observer(observer, aSelector);
            [g_fixture_captured addObject:@[observer, NSStringFromSelector(aSelector), name]];
        }
        bool fail = false;
        if (g_fixture_add_countdown > 0) {
            g_fixture_add_countdown -= 1;
            fail = g_fixture_add_countdown == 0;
        }
        if (fail) {
            [NSException raise:@"GlassFixtureAddedObserverFailure" format:@"injected add failure"];
        }
        forwarding = true;
        @try {
            original(self, @selector(addObserver:selector:name:object:), observer, aSelector, name, object);
        } @finally {
            forwarding = false;
        }
    };
    method_setImplementation(method, imp_implementationWithBlock(hook));
}

static void glass_fixture_hook_method_once(Method method, Method *seen, int *count) {
    if (method == NULL) return;
    for (int i = 0; i < *count; i++) {
        if (seen[i] == method) return;
    }
    if (*count >= 6) return;
    seen[*count] = method;
    *count += 1;
    glass_fixture_install_selector_hook(method);
}

int32_t glass_fixture_hooks_install(void) {
    if (g_fixture_hooks_installed) return 1;
    @autoreleasepool {
        if (g_fixture_captured == nil) g_fixture_captured = [[NSMutableArray alloc] init];
        SEL selectorAdd = @selector(addObserver:selector:name:object:);
        Method center = class_getInstanceMethod([NSNotificationCenter class], selectorAdd);
        Method distributed = class_getInstanceMethod([NSDistributedNotificationCenter class], selectorAdd);
        Method kvo = class_getInstanceMethod([NSObject class], @selector(addObserver:forKeyPath:options:context:));
        if (!center || !kvo || g_fixture_captured == nil) return 0;

        Method seen[6] = {NULL, NULL, NULL, NULL, NULL, NULL};
        int seen_count = 0;
        glass_fixture_hook_method_once(center, seen, &seen_count);
        glass_fixture_hook_method_once(distributed, seen, &seen_count);
        glass_fixture_hook_method_once(
            class_getInstanceMethod([[NSNotificationCenter defaultCenter] class], selectorAdd),
            seen, &seen_count);
        glass_fixture_hook_method_once(
            class_getInstanceMethod([[[NSWorkspace sharedWorkspace] notificationCenter] class], selectorAdd),
            seen, &seen_count);
        glass_fixture_hook_method_once(
            class_getInstanceMethod([[NSDistributedNotificationCenter defaultCenter] class], selectorAdd),
            seen, &seen_count);

        GlassFixtureKVOImp kvo_orig = (GlassFixtureKVOImp)method_getImplementation(kvo);
        if (!kvo_orig) return 0;
        id kvo_imp = ^(id self, id observer, NSString *keyPath, NSKeyValueObservingOptions options, void *context) {
            if (self == NSApp && observer && object_getClass(observer) == objc_getClass("GlassMacWatcher") &&
                [keyPath isEqualToString:@"appearance"]) {
                if (g_fixture_fail_kvo_next != 0) {
                    g_fixture_fail_kvo_next = 0;
                    [NSException raise:@"GlassFixtureKVOObserverFailure" format:@"injected KVO failure"];
                }
                glass_fixture_instrument_observer(observer, @selector(observeValueForKeyPath:ofObject:change:context:));
            }
            kvo_orig(self, @selector(addObserver:forKeyPath:options:context:), observer, keyPath, options, context);
        };
        method_setImplementation(kvo, imp_implementationWithBlock(kvo_imp));
        g_fixture_hooks_installed = true;
    }
    return 1;
}

int32_t glass_fixture_hooks_reset(void) {
    if (!g_fixture_hooks_installed) return 0;
    [g_fixture_captured removeAllObjects];
    g_fixture_add_countdown = 0;
    g_fixture_fail_kvo_next = 0;
    g_fixture_fired_workspace = 0;
    g_fixture_fired_system = 0;
    g_fixture_fired_theme = 0;
    return 1;
}

int32_t glass_fixture_fail_add_on(int32_t nth) {
    g_fixture_add_countdown = nth > 0 ? nth : 0;
    return 1;
}

int32_t glass_fixture_fail_kvo_next(int32_t on) {
    g_fixture_fail_kvo_next = on != 0 ? 1 : 0;
    return 1;
}

int32_t glass_fixture_captured_count(void) {
    return g_fixture_captured == nil ? 0 : (int32_t)g_fixture_captured.count;
}

int32_t glass_fixture_invoke_captured(int32_t index) {
    if (g_fixture_captured == nil || index < 0) return 0;
    NSUInteger count = g_fixture_captured.count;
    if ((NSUInteger)index >= count) return 0;
    NSArray *record = g_fixture_captured[(NSUInteger)index];
    if (![record isKindOfClass:[NSArray class]] || record.count < 3) return 0;
    id target = record[0];
    NSString *selectorName = record[1];
    if (target == nil || ![selectorName isKindOfClass:[NSString class]]) return 0;
    SEL selector = NSSelectorFromString(selectorName);
    if (selector == NULL || ![target respondsToSelector:selector]) return 0;
    IMP imp = [target methodForSelector:selector];
    if (imp == NULL) return 0;
    id notification = [record[2] isKindOfClass:[NSString class]]
        ? [NSNotification notificationWithName:record[2] object:nil] : nil;
    ((GlassFixtureSignalImp)imp)(target, selector, notification);
    return 1;
}

int32_t glass_fixture_offmain_invoke_captured(int32_t index) {
    if (g_fixture_captured == nil || index < 0 || (NSUInteger)index >= g_fixture_captured.count) return 0;
    NSArray *record = g_fixture_captured[(NSUInteger)index];
    if (![record isKindOfClass:[NSArray class]] || record.count < 3) return 0;
    id target = record[0];
    SEL selector = NSSelectorFromString(record[1]);
    id notification = [NSNotification notificationWithName:record[2] object:nil];
    __block int32_t invoked = 0;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
        @autoreleasepool {
            if ([target respondsToSelector:selector]) {
                GlassFixtureSignalImp imp = (GlassFixtureSignalImp)[target methodForSelector:selector];
                imp(target, selector, notification);
                invoked = 1;
            }
        }
        dispatch_semaphore_signal(sem);
    });
    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
    return invoked;
}

int32_t glass_fixture_pump_main(void) {
    if (!NSThread.isMainThread) return 0;
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    return 1;
}

int32_t glass_fixture_fired_workspace(void) { return g_fixture_fired_workspace; }
int32_t glass_fixture_fired_system(void) { return g_fixture_fired_system; }
int32_t glass_fixture_fired_theme(void) { return g_fixture_fired_theme; }

int32_t glass_fixture_open_fd_count(void) {
    int32_t count = 0;
    for (int fd = 0; fd < 1024; fd++) {
        if (fcntl(fd, F_GETFD) >= 0) count += 1;
    }
    return count;
}

int32_t glass_fixture_close_fd(int32_t fd) {
    if (fd < 0) return 0;
    return close(fd) == 0 ? 1 : 0;
}

int32_t glass_fixture_post_system(int32_t count) {
    if (count <= 0) return 0;
    int32_t i = 0;
    while (i < count) {
        [[NSNotificationCenter defaultCenter] postNotificationName:NSSystemColorsDidChangeNotification object:nil];
        i += 1;
    }
    return i;
}

int32_t glass_fixture_post_workspace(int32_t count) {
    if (count <= 0) return 0;
    int32_t i = 0;
    while (i < count) {
        [[[NSWorkspace sharedWorkspace] notificationCenter]
            postNotificationName:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification
                          object:nil];
        i += 1;
    }
    return i;
}

int32_t glass_fixture_burst(int32_t count) {
    return glass_fixture_post_system(count);
}

int32_t glass_fixture_appearance_begin(void) {
    NSApplication *app = [NSApplication sharedApplication];
    if (!g_fixture_saved_appearance_set) {
        g_fixture_saved_appearance = app.appearance;
        g_fixture_saved_appearance_set = true;
    }
    return 1;
}

int32_t glass_fixture_appearance_set(int32_t mode) {
    (void)glass_fixture_appearance_begin();
    NSApplication *app = [NSApplication sharedApplication];
    NSAppearance *appearance = nil;
    if (mode == 0) {
        appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    } else if (mode == 1) {
        appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    }
    app.appearance = appearance;
    return 1;
}

int32_t glass_fixture_appearance_restore(void) {
    if (g_fixture_saved_appearance_set) {
        NSApplication *app = [NSApplication sharedApplication];
        app.appearance = g_fixture_saved_appearance;
        g_fixture_saved_appearance = nil;
        g_fixture_saved_appearance_set = false;
    }
    return 1;
}

int32_t glass_fixture_offmain_run(GlassFixtureOffmainCallback callback) {
    if (callback == NULL) return 0;
    __block int32_t passed = 0;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    if (sem == NULL) return 0;
    dispatch_queue_t queue = dispatch_queue_create("glass.fixture.offmain", DISPATCH_QUEUE_SERIAL);
    if (queue == NULL) return 0;
    dispatch_async(queue, ^{
        @autoreleasepool {
            passed = callback() == 1 ? 1 : 0;
        }
        dispatch_semaphore_signal(sem);
    });
    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
    return passed;
}

int32_t glass_fixture_visibility_flags(void) {
    NSApplication *app = NSApp;
    if (app == nil) return 0;
    int32_t flags = 0;
    NSInteger visible = 0;
    NSArray<NSWindow *> *windows = app.windows;
    for (NSUInteger i = 0; i < windows.count; i++) {
        if (windows[i].isVisible) visible += 1;
    }
    if (visible > 0) flags |= 1;
    if ([app keyWindow] != nil) flags |= 2;
    if (app.isActive) flags |= 4;
    if ([app mainWindow] != nil) flags |= 8;
    return flags;
}
