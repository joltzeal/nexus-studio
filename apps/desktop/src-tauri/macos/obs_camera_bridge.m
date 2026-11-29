#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#include <crt_externs.h>
#include <dispatch/dispatch.h>
#include <stdlib.h>
#include <string.h>

static NSString *gCameraDisplayName = nil;
static NSString *gCameraModelIdentifier = nil;
static NSString *gSourceMatchSubstring = nil;
static AVCaptureDevicePosition gCameraPosition = AVCaptureDevicePositionUnspecified;

static IMP gOriginalLocalizedName = NULL;
static IMP gOriginalModelID = NULL;
static IMP gOriginalPosition = NULL;
static IMP gOriginalIsSuspended = NULL;

static BOOL rvc_isTargetVirtualSource(AVCaptureDevice *device) {
  if (!device || !gOriginalLocalizedName) {
    return NO;
  }
  NSString *nativeName =
      ((NSString * (*)(id, SEL)) gOriginalLocalizedName)(device, @selector(localizedName));
  if (!nativeName || nativeName.length == 0) {
    return NO;
  }
  NSString *needle = gSourceMatchSubstring ?: @"OBS Virtual Camera";
  return [nativeName rangeOfString:needle options:NSCaseInsensitiveSearch].location != NSNotFound;
}

static NSString *rvc_bridgedLocalizedName(AVCaptureDevice *self, SEL _cmd) {
  if (rvc_isTargetVirtualSource(self) && gCameraDisplayName) {
    return gCameraDisplayName;
  }
  return ((NSString * (*)(id, SEL)) gOriginalLocalizedName)(self, _cmd);
}

static NSString *rvc_bridgedModelID(AVCaptureDevice *self, SEL _cmd) {
  if (rvc_isTargetVirtualSource(self) && gCameraModelIdentifier) {
    return gCameraModelIdentifier;
  }
  return ((NSString * (*)(id, SEL)) gOriginalModelID)(self, _cmd);
}

static AVCaptureDevicePosition rvc_bridgedPosition(AVCaptureDevice *self, SEL _cmd) {
  if (rvc_isTargetVirtualSource(self) && gCameraPosition != AVCaptureDevicePositionUnspecified) {
    return gCameraPosition;
  }
  return ((AVCaptureDevicePosition(*)(id, SEL))gOriginalPosition)(self, _cmd);
}

static BOOL rvc_bridgedIsSuspended(AVCaptureDevice *self, SEL _cmd) {
  if ([self hasMediaType:AVMediaTypeVideo] || [self hasMediaType:AVMediaTypeMuxed]) {
    if (!rvc_isTargetVirtualSource(self)) {
      return YES;
    }
  }
  return gOriginalIsSuspended ? ((BOOL(*)(id, SEL))gOriginalIsSuspended)(self, _cmd) : NO;
}

static Class rvc_implementingClass(Class startClass, SEL selector) {
  Class current = startClass;
  while (current) {
    unsigned int methodCount = 0;
    Method *methods = class_copyMethodList(current, &methodCount);
    for (unsigned int i = 0; i < methodCount; i++) {
      if (method_getName(methods[i]) == selector) {
        free(methods);
        return current;
      }
    }
    free(methods);
    current = class_getSuperclass(current);
  }
  return nil;
}

static BOOL rvc_shouldSkipCurrentProcess(void) {
  int *argcPtr = _NSGetArgc();
  char ***argvPtr = _NSGetArgv();
  if (!argcPtr || !argvPtr || !*argvPtr) {
    return NO;
  }
  int argc = *argcPtr;
  char **argv = *argvPtr;
  for (int i = 1; i < argc; i++) {
    if (!argv[i]) {
      continue;
    }
    if (strncmp(argv[i], "--type=renderer", 15) == 0 ||
        strncmp(argv[i], "--type=gpu-process", 18) == 0) {
      return YES;
    }
  }
  return NO;
}

__attribute__((constructor)) static void rvc_initializeBridge(void) {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    const char *nameEnv = getenv("RACCOON_OBS_CAMERA_NAME");
    if (!nameEnv || !nameEnv[0] || rvc_shouldSkipCurrentProcess()) {
      return;
    }

    gCameraDisplayName = [NSString stringWithUTF8String:nameEnv];
    if (!gCameraDisplayName || gCameraDisplayName.length == 0) {
      return;
    }

    const char *modelEnv = getenv("RACCOON_OBS_CAMERA_MODEL");
    gCameraModelIdentifier = (modelEnv && modelEnv[0])
                                 ? ([NSString stringWithUTF8String:modelEnv] ?: gCameraDisplayName)
                                 : gCameraDisplayName;

    const char *sourceEnv = getenv("RACCOON_OBS_SOURCE_MATCH");
    if (sourceEnv && sourceEnv[0]) {
      gSourceMatchSubstring = [NSString stringWithUTF8String:sourceEnv];
    }

    const char *posEnv = getenv("RACCOON_OBS_CAMERA_POSITION");
    if (posEnv && strcmp(posEnv, "front") == 0) {
      gCameraPosition = AVCaptureDevicePositionFront;
    } else if (posEnv && strcmp(posEnv, "back") == 0) {
      gCameraPosition = AVCaptureDevicePositionBack;
    }

    Class targetClass = NSClassFromString(@"AVCaptureDALDevice");
    if (!targetClass) {
      targetClass = [AVCaptureDevice class];
    }

    Class nameOwner = rvc_implementingClass(targetClass, @selector(localizedName));
    if (nameOwner) {
      Method m = class_getInstanceMethod(nameOwner, @selector(localizedName));
      if (m) {
        gOriginalLocalizedName = method_setImplementation(m, (IMP)rvc_bridgedLocalizedName);
      }
    }

    Class modelOwner = rvc_implementingClass(targetClass, @selector(modelID));
    if (modelOwner) {
      Method m = class_getInstanceMethod(modelOwner, @selector(modelID));
      if (m) {
        gOriginalModelID = method_setImplementation(m, (IMP)rvc_bridgedModelID);
      }
    }

    Class positionOwner = rvc_implementingClass(targetClass, @selector(position));
    if (positionOwner) {
      Method m = class_getInstanceMethod(positionOwner, @selector(position));
      if (m) {
        gOriginalPosition = method_setImplementation(m, (IMP)rvc_bridgedPosition);
      }
    }

    Class suspendedOwner = rvc_implementingClass(targetClass, @selector(isSuspended));
    if (suspendedOwner) {
      Method m = class_getInstanceMethod(suspendedOwner, @selector(isSuspended));
      if (m) {
        gOriginalIsSuspended = method_setImplementation(m, (IMP)rvc_bridgedIsSuspended);
      }
    }
  });
}
