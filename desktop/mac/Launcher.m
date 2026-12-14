#import <AppKit/AppKit.h>

static NSURL *base;
static NSURL *hosted;
static NSURL *loopback;
static NSTask *service;
static BOOL verifying;

static void stopService(void) {
    if (service.running) {
        [service terminate];
        [service waitUntilExit];
    }
    service = nil;
}

static void fail(NSString *reason) {
    stopService();
    if (verifying) {
        fprintf(stderr, "%s\n", reason.UTF8String);
    } else {
        NSAlert *alert = [[NSAlert alloc] init];
        alert.messageText = @"Trigger could not open";
        alert.informativeText = reason;
        [alert runModal];
    }
    exit(1);
}

static BOOL healthy(void) {
    NSURL *url = [base URLByAppendingPathComponent:@"api/health"];
    NSURLRequest *request = [NSURLRequest requestWithURL:url
                         cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:1];
    dispatch_semaphore_t gate = dispatch_semaphore_create(0);
    __block BOOL ok = NO;
    [[[NSURLSession sharedSession] dataTaskWithRequest:request completionHandler:
      ^(NSData *data, NSURLResponse *response, NSError *error) {
        if (!error && [response.URL isEqual:url] && data.length < 1024) {
            id info = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
            ok = [info isKindOfClass:NSDictionary.class] &&
                 [info[@"name"] isEqual:@"Trigger"] && [info[@"ready"] isEqual:@YES];
        }
        dispatch_semaphore_signal(gate);
    }] resume];
    return dispatch_semaphore_wait(gate, dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC)) == 0 && ok;
}

static void ensureService(void) {
    if (healthy()) return;
    NSFileManager *fm = NSFileManager.defaultManager;
    NSURL *project = [NSBundle.mainBundle.bundleURL.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"Trigger"];
    if (![fm fileExistsAtPath:[project URLByAppendingPathComponent:@"dist/index.html"].path])
        fail(@"Keep Trigger.app next to the Trigger project folder. Run npm ci and npm run build in that folder if you downloaded only the source.");
    NSArray *candidates = @[[NSHomeDirectory() stringByAppendingPathComponent:@".local/bin/node"],
                            @"/opt/homebrew/bin/node", @"/usr/local/bin/node"];
    NSString *node = nil;
    for (NSString *candidate in candidates)
        if ([fm isExecutableFileAtPath:candidate]) { node = candidate; break; }
    if (!node) fail(@"Install Node.js 22.16 or later to run the local service.");
    NSURL *local = [project URLByAppendingPathComponent:@".env"];
    NSURL *config = [fm fileExistsAtPath:local.path] ? local :
        [project.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"work/trigger.env"];
    service = [NSTask new];
    service.currentDirectoryURL = project;
    service.executableURL = [NSURL fileURLWithPath:node];
    service.arguments = @[@"--disable-warning=ExperimentalWarning", [@"--env-file-if-exists=" stringByAppendingString:config.path], @"server/index.js"];
    NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
    environment[@"HOST"] = @"127.0.0.1";
    environment[@"PORT"] = @"8787";
    service.environment = environment;
    service.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    service.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![service launchAndReturnError:NULL]) fail(@"Could not start Node.js. Check the installation and the project folder.");
    for (int i = 0; i < 90; i++) {
        [NSThread sleepForTimeInterval:0.1];
        if (healthy()) return;
        if (!service.running) break;
    }
    fail(@"Check that port 8787 is available, Node.js is up to date and npm ci has run in the Trigger folder.");
}

@interface Launcher : NSObject <NSApplicationDelegate>
@property(nonatomic, strong) NSStatusItem *item;
@end

@implementation Launcher
- (void)openWindow:(id)sender {
    if ([sender isKindOfClass:NSMenuItem.class]) {
        base = [(NSMenuItem *)sender tag] == 1 ? loopback : hosted;
    }
    if ([base isEqual:loopback]) ensureService();
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    NSURL *chrome = [workspace URLForApplicationWithBundleIdentifier:@"com.google.Chrome"];
    if (chrome) {
        // App mode retains access to installed Wallet Standard extensions.
        NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
        config.createsNewApplicationInstance = YES;
        config.arguments = @[[@"--app=" stringByAppendingString:base.absoluteString]];
        [workspace openApplicationAtURL:chrome configuration:config completionHandler:
            ^(NSRunningApplication *app, NSError *error) { if (error) [workspace openURL:base]; }];
    } else {
        [workspace openURL:base];
    }
}
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    self.item.button.title = @"///";
    self.item.button.font = [NSFont boldSystemFontOfSize:15];
    self.item.button.toolTip = @"Trigger";
    NSMenu *menu = [NSMenu new];
    [menu addItemWithTitle:@"Open Trigger" action:@selector(openWindow:) keyEquivalent:@""].target = self;
    NSMenuItem *local = [menu addItemWithTitle:@"Open local workspace" action:@selector(openWindow:) keyEquivalent:@""];
    local.target = self;
    local.tag = 1;
    [menu addItemWithTitle:@"Quit Trigger" action:@selector(terminate:) keyEquivalent:@""].target = NSApp;
    self.item.menu = menu;
    [self openWindow:nil];
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)flag {
    [self openWindow:nil];
    return YES;
}
- (void)applicationWillTerminate:(NSNotification *)notification { stopService(); }
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        loopback = [NSURL URLWithString:@"http://127.0.0.1:8787/"];
        hosted = [NSURL URLWithString:@"https://trigger-production-5dc72541.up.railway.app/"];
        base = hosted;
        verifying = argc > 1 && strcmp(argv[1], "--verify") == 0;
        if (verifying) {
            base = loopback;
            ensureService();
            puts(service ? "Trigger launcher started and verified the local service" : "Existing Trigger service verified");
            stopService();
        } else {
            NSApplication *app = NSApplication.sharedApplication;
            Launcher *launcher = [Launcher new];
            [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
            app.delegate = launcher;
            [app run];
            (void)launcher;
        }
    }
    return 0;
}
