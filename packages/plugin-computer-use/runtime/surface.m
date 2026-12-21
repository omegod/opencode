// Local bridge from the DSH receiver's borrowed IOSurface to Rune's MachReceiver.
// Only the trusted frame callback in frames.mjs loads this Node-API module.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include <mach/mach.h>
#include <servers/bootstrap.h>
#include <node_api.h>

// Wire layout: packages/desktop/crates/browser-pane/src/mach_pipe.rs, FrameSendMsg.
typedef struct {
    mach_msg_header_t header;
    mach_msg_body_t body;
    mach_msg_port_descriptor_t port;
    uint64_t channel, frame;
    uint32_t width, height;
} Frame;
_Static_assert(sizeof(Frame) == 64 && offsetof(Frame, channel) == 40, "Unexpected Mach ABI");

// DSH recycles its producer pool as soon as release(deliveryId) is called. Rune
// can retain a displayed frame indefinitely. Give it an independent snapshot
// before returning that credit; neither JavaScript nor Core sees pixel bytes.
static IOSurfaceRef snapshot(IOSurfaceRef src) {
    size_t width = IOSurfaceGetWidth(src), height = IOSurfaceGetHeight(src);
    if (!width || !height || width > 1440 || height > 1440 || IOSurfaceGetBytesPerElement(src) != 4) return NULL;
    IOSurfaceRef dst = IOSurfaceCreate((__bridge CFDictionaryRef)@{
        (id)kIOSurfaceWidth: @(width), (id)kIOSurfaceHeight: @(height),
        (id)kIOSurfaceBytesPerElement: @4, (id)kIOSurfacePixelFormat: @(IOSurfaceGetPixelFormat(src))
    });
    if (!dst) return NULL;
    if (IOSurfaceLock(src, kIOSurfaceLockReadOnly, NULL) != kIOReturnSuccess) {
        CFRelease(dst);
        return NULL;
    }
    if (IOSurfaceLock(dst, 0, NULL) != kIOReturnSuccess) {
        IOSurfaceUnlock(src, kIOSurfaceLockReadOnly, NULL);
        CFRelease(dst);
        return NULL;
    }
    const uint8_t *in = IOSurfaceGetBaseAddress(src);
    uint8_t *out = IOSurfaceGetBaseAddress(dst);
    size_t a = IOSurfaceGetBytesPerRow(src), b = IOSurfaceGetBytesPerRow(dst);
    for (size_t y = 0; y < height; ++y) memcpy(out + y * b, in + y * a, width * 4);
    IOSurfaceUnlock(dst, 0, NULL);
    IOSurfaceUnlock(src, kIOSurfaceLockReadOnly, NULL);
    return dst;
}

static bool publish(const char *service, Frame *msg, IOSurfaceRef src) {
    mach_port_t target = MACH_PORT_NULL;
    if (bootstrap_look_up(bootstrap_port, service, &target) != KERN_SUCCESS) return false;
    IOSurfaceRef copy = snapshot(src);
    mach_port_t port = copy ? IOSurfaceCreateMachPort(copy) : MACH_PORT_NULL;
    if (copy) CFRelease(copy);
    mach_msg_return_t result = MACH_SEND_INVALID_DEST;
    if (MACH_PORT_VALID(port)) {
        msg->header.msgh_bits = MACH_MSGH_BITS_COMPLEX | MACH_MSGH_BITS(MACH_MSG_TYPE_COPY_SEND, 0);
        msg->header.msgh_remote_port = target;
        msg->header.msgh_size = sizeof(Frame);
        msg->body.msgh_descriptor_count = 1;
        msg->port.name = port;
        msg->port.disposition = MACH_MSG_TYPE_COPY_SEND;
        msg->port.type = MACH_MSG_PORT_DESCRIPTOR;
        msg->width = (uint32_t)IOSurfaceGetWidth(src);
        msg->height = (uint32_t)IOSurfaceGetHeight(src);
        result = mach_msg(&msg->header, MACH_SEND_MSG | MACH_SEND_TIMEOUT, sizeof(Frame), 0,
                          MACH_PORT_NULL, 0, MACH_PORT_NULL);
        mach_port_deallocate(mach_task_self(), port);
    }
    mach_port_deallocate(mach_task_self(), target);
    // Drop a late frame instead of blocking Computer Use on the UI.
    return result == MACH_MSG_SUCCESS || result == MACH_SEND_TIMED_OUT;
}

static napi_value sendFrame(napi_env env, napi_callback_info info) {
    napi_value args[4], result;
    size_t argc = 4, length = 0;
    char service[BOOTSTRAP_MAX_NAME_LEN];
    void *handle = NULL;
    Frame msg = {0};
    IOSurfaceRef surface = NULL;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 4 ||
        napi_get_value_string_utf8(env, args[0], service, sizeof(service), NULL) != napi_ok ||
        napi_get_value_int64(env, args[1], (int64_t *)&msg.channel) != napi_ok ||
        napi_get_value_int64(env, args[2], (int64_t *)&msg.frame) != napi_ok ||
        napi_get_buffer_info(env, args[3], &handle, &length) != napi_ok || length != sizeof(surface)) {
        napi_throw_type_error(env, NULL, "Invalid preview frame");
        return NULL;
    }
    memcpy(&surface, handle, sizeof(surface));
    @autoreleasepool {
        napi_get_boolean(env, surface && publish(service, &msg, surface), &result);
    }
    return result;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "sendFrame", NAPI_AUTO_LENGTH, sendFrame, NULL, &fn);
    return fn;
}
