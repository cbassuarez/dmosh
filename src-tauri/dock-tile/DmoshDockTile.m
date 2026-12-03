#import <AppKit/AppKit.h>

// The Dock hosts this plug-in while dmosh is closed. It renders the bundled
// transparent icon once and does no background work in the system process.
@interface DmoshDockTile : NSObject <NSDockTilePlugIn>
@property(nonatomic, strong) NSDockTile *dockTile;
@end

@implementation DmoshDockTile

- (void)setDockTile:(NSDockTile *)dockTile {
  _dockTile = dockTile;
  if (dockTile == nil) return;

  NSBundle *bundle = [NSBundle bundleForClass:[DmoshDockTile class]];
  NSURL *imageURL = [bundle URLForResource:@"flower" withExtension:@"icns"];
  if (imageURL == nil) return;
  NSImage *image = [[NSImage alloc] initWithContentsOfURL:imageURL];
  if (image == nil) return;

  NSSize size = dockTile.size;
  NSImageView *view = [[NSImageView alloc]
      initWithFrame:NSMakeRect(0, 0, size.width, size.height)];
  view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  view.image = image;
  view.imageScaling = NSImageScaleProportionallyUpOrDown;
  view.imageAlignment = NSImageAlignCenter;
  view.imageFrameStyle = NSImageFrameNone;
  dockTile.contentView = view;
  [dockTile display];
}

@end
