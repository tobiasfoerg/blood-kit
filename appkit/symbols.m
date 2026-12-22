#import <AppKit/AppKit.h>

// Draw a public template into caller-owned memory. Never export an NSImage or
// retain the context across requests.
static uint8_t draw_symbol(const char *name, double points, uint8_t weight,
                     uint32_t side, uint8_t *rgba) {
    if (![NSThread isMainThread]) return 0;
    @autoreleasepool {
        if (@available(macOS 11.0, *)) {
            NSString *key = [NSString stringWithUTF8String:name];
            NSImage *source = [NSImage imageWithSystemSymbolName:key accessibilityDescription:nil];
            if (!source) return 0;
            NSFontWeight w = weight == 2 ? NSFontWeightSemibold :
                             weight == 1 ? NSFontWeightMedium : NSFontWeightRegular;
            NSImageSymbolConfiguration *config =
                [NSImageSymbolConfiguration configurationWithPointSize:points weight:w];
            if (@available(macOS 13.0, *)) {
                config = [config configurationByApplyingConfiguration:
                    [NSImageSymbolConfiguration configurationPreferringMonochrome]];
            }
            NSImage *image = [source imageWithSymbolConfiguration:config];
            NSSize size = image.size;
            if (!(size.width > 0 && size.height > 0)) return 0;
            CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
            CGContextRef ctx = CGBitmapContextCreate(rgba, side, side, 8, side * 4, rgb,
                kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
            CGColorSpaceRelease(rgb);
            if (!ctx) return 0;
            // Preserve symbol proportions. Align the optical center to the slot,
            // using a scaled CTM so AppKit draws directly at backing resolution.
            CGFloat scale = side / MAX(size.width, size.height);
            CGContextTranslateCTM(ctx, round((side-size.width*scale)*0.5),
                                       round((side-size.height*scale)*0.5));
            CGContextScaleCTM(ctx, scale, scale);
            [NSGraphicsContext saveGraphicsState];
            @try {
                NSGraphicsContext.currentContext =
                    [NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO];
                [image drawInRect:NSMakeRect(0,0,size.width,size.height)
                         fromRect:NSZeroRect operation:NSCompositingOperationSourceOver
                         fraction:1 respectFlipped:NO hints:nil];
            } @finally {
                [NSGraphicsContext restoreGraphicsState];
                CGContextRelease(ctx);
            }
            return 1;
        }
        return 0;
    }
}

uint8_t glass_symbol(const char *name, double points, uint8_t weight,
                     uint32_t side, uint8_t *rgba) {
    // Keep Objective-C exceptions on this side of the Rust boundary.
    @try {
        return draw_symbol(name, points, weight, side, rgba);
    } @catch (NSException *exception) {
        return 0;
    }
}
