#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>
#include "vision_he.h"

static CGImageRef pixels(CGImageSourceRef source,NSInteger edge) {
    NSDictionary *options=@{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways:@YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform:@YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize:@(edge),
        (__bridge NSString *)kCGImageSourceShouldCacheImmediately:@YES,
    };
    return CGImageSourceCreateThumbnailAtIndex(source,0,(__bridge CFDictionaryRef)options);
}

// Render only the visible image. Do not copy the original EXIF, GPS,
// thumbnails, paths, or other source properties into the chat journal.
static NSString *preview(CGImageSourceRef source) {
    CGImageRef image=pixels(source,560);
    if(!image)return nil;
    NSMutableData *data=[NSMutableData data];
    CGImageDestinationRef dest=CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data,CFSTR("public.jpeg"),1,NULL);
    if(!dest){CGImageRelease(image);return nil;}
    NSDictionary *options=@{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality:@0.76};
    CGImageDestinationAddImage(dest,image,(__bridge CFDictionaryRef)options);
    BOOL ok=CGImageDestinationFinalize(dest);
    CFRelease(dest);
    CGImageRelease(image);
    return ok&&data.length<=180*1024?[data base64EncodedStringWithOptions:0]:nil;
}

static NSString *transcript(NSArray<VNRecognizedTextObservation *> *rows,NSArray<NSDictionary *> *hebrew){
    NSMutableArray *lines=[hebrew mutableCopy];
    for(VNRecognizedTextObservation *row in rows){
        VNRecognizedText *best=[row topCandidates:1].firstObject;
        if(best.confidence<0.30||!best.string.length)continue;
        // An unsupported script can also produce a spurious Vision reading.
        // Resolve duplicates by physical position, preserving repeated rows.
        CGRect box=row.boundingBox;
        BOOL covered=NO;
        for(NSDictionary *line in hebrew){
            CGRect overlap=CGRectIntersection(box,[line[@"box"] rectValue]);
            if(!CGRectIsNull(overlap)&&overlap.size.width*overlap.size.height>0.5*box.size.width*box.size.height){
                covered=YES;
                break;
            }
        }
        if(!covered)[lines addObject:@{@"box":[NSValue valueWithRect:box],@"text":best.string}];
    }
    if(hebrew.count){
        [lines sortUsingComparator:^NSComparisonResult(NSDictionary *a,NSDictionary *b){
            return [@(CGRectGetMidY([b[@"box"] rectValue])) compare:@(CGRectGetMidY([a[@"box"] rectValue]))];
        }];
    }
    return [[lines valueForKey:@"text"] componentsJoinedByString:@"\n"];
}

static int inspect(CGImageSourceRef source, uint8_t *output,size_t capacity,const uint8_t *model,size_t modelSize) {
    NSString *kind=(__bridge NSString *)CGImageSourceGetType(source);
    if(![@[@"public.png",@"public.jpeg",@"public.heic",@"public.heif",@"org.webmproject.webp"] containsObject:kind]||
       CGImageSourceGetCount(source)!=1)return 0;
    NSDictionary *props=CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source,0,NULL));
    size_t width=[props[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedIntegerValue];
    size_t height=[props[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedIntegerValue];
    if(!width||!height)return 0;
    if(width>16384||height>16384||width*height>50000000)return -1;
    if([props[(__bridge NSString *)kCGImagePropertyOrientation] integerValue]>=5){
        size_t swap=width; width=height; height=swap;
    }
    CGImageRef image=pixels(source,2560);
    if(!image)return 0;
    VNImageRequestHandler *handler=[[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
    VNRecognizeTextRequest *ocr=[VNRecognizeTextRequest new];
    ocr.automaticallyDetectsLanguage=YES;
    ocr.usesLanguageCorrection=NO;
    ocr.recognitionLevel=VNRequestTextRecognitionLevelAccurate;
    VNClassifyImageRequest *classification=[VNClassifyImageRequest new];
    BOOL read=[handler performRequests:@[ocr] error:nil];
    BOOL classified=[handler performRequests:@[classification] error:nil];
    NSArray *hebrew=modelSize ? hebrewText(image,model,modelSize) : @[];
    CGImageRelease(image);
    if(!read&&!classified&&!hebrew.count)return -2;
    NSMutableArray *labels=[NSMutableArray array];
    for(VNClassificationObservation *item in classification.results){
        if(item.confidence<0.32)continue;
        [labels addObject:item.identifier];
        if(labels.count>=6)break;
    }
    // A completed recognition pass with no accepted lines provides no Hebrew evidence.
    NSDictionary *report=@{@"width":@(width),@"height":@(height),@"labels":labels,@"hebrewOcr":hebrew.count?@YES:@NO,
      @"text":transcript(ocr.results,hebrew),@"thumbnail":preview(source)?:@""};
    NSData *json=[NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    if(!json.length||json.length>capacity)return -1;
    [json getBytes:output length:json.length];
    return (int)json.length;
}

int souldex_image(const uint8_t *input,size_t count,uint8_t *output,size_t capacity,
                  const uint8_t *model,size_t modelSize) {
    @autoreleasepool {
        @try {
            NSData *data=[NSData dataWithBytes:input length:count];
            CGImageSourceRef source=CGImageSourceCreateWithData((__bridge CFDataRef)data,NULL);
            if(!source)return 0;
            @try { return inspect(source,output,capacity,model,modelSize); }
            @finally { CFRelease(source); }
        } @catch(NSException *exception) { return 0; }
    }
}
