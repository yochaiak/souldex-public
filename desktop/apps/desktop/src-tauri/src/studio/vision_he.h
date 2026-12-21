// Use the local Tesseract 5 C API when present. Vision remains available on
// Macs without it. The language data is compiled in, never downloaded or
// selected by a query. Only decoded grayscale pixels reach Tesseract.
#if __has_include(<tesseract/capi.h>)
#include <dlfcn.h>
#include <tesseract/capi.h>
#undef BOOL

static NSArray<NSDictionary *> *hebrewText(CGImageRef image,const uint8_t *model,size_t modelSize) {
    static void *library;
    static dispatch_once_t once;
    dispatch_once(&once,^{
        library=dlopen("/opt/homebrew/opt/tesseract/lib/libtesseract.5.dylib",RTLD_LOCAL|RTLD_LAZY);
    });
    if(!library)return @[];
    // Do not link a required third-party library into the application.
#define LOAD(name) __typeof__(&Tess##name) name=dlsym(library,"Tess" #name); if(!name)return @[]
    LOAD(BaseAPICreate);
    LOAD(BaseAPIDelete);
    LOAD(BaseAPIInit5);
    LOAD(BaseAPISetImage);
    LOAD(BaseAPISetPageSegMode);
    LOAD(BaseAPISetSourceResolution);
    LOAD(BaseAPIRecognize);
    LOAD(BaseAPIGetIterator);
    LOAD(ResultIteratorConfidence);
    LOAD(ResultIteratorGetUTF8Text);
    LOAD(ResultIteratorGetPageIteratorConst);
    LOAD(PageIteratorBoundingBox);
    LOAD(ResultIteratorNext);
    LOAD(ResultIteratorDelete);
    LOAD(DeleteText);
    LOAD(MonitorCreate);
    LOAD(MonitorSetDeadlineMSecs);
    LOAD(MonitorDelete);
#undef LOAD
    size_t w=CGImageGetWidth(image), h=CGImageGetHeight(image);
    if(!w||!h||w>2560||h>2560)return @[];
    CGColorSpaceRef space=CGColorSpaceCreateDeviceGray();
    CGContextRef canvas=CGBitmapContextCreate(NULL,w,h,8,w,space,(CGBitmapInfo)kCGImageAlphaNone);
    CGColorSpaceRelease(space);
    if(!canvas)return @[];
    CGContextSetGrayFillColor(canvas,1,1);
    CGContextFillRect(canvas,CGRectMake(0,0,w,h));
    CGContextDrawImage(canvas,CGRectMake(0,0,w,h),image);
    NSMutableArray *lines=[NSMutableArray array];
    TessBaseAPI *api=BaseAPICreate();
    if(api&&BaseAPIInit5(api,(const char *)model,(int)modelSize,"heb",OEM_LSTM_ONLY,NULL,0,NULL,NULL,0,1)==0){
        BaseAPISetImage(api,CGBitmapContextGetData(canvas),(int)w,(int)h,1,(int)w);
        BaseAPISetPageSegMode(api,PSM_SPARSE_TEXT);
        BaseAPISetSourceResolution(api,200);
        ETEXT_DESC *monitor=MonitorCreate();
        if(monitor){
            MonitorSetDeadlineMSecs(monitor,3000);
            if(BaseAPIRecognize(api,monitor)==0){
                TessResultIterator *it=BaseAPIGetIterator(api);
                if(it){
                    do{
                        // Latin words forced through a Hebrew recognizer
                        // can resemble low-confidence Hebrew words.
                        if(ResultIteratorConfidence(it,RIL_TEXTLINE)<78)continue;
                        int left,top,right,bottom;
                        if(!PageIteratorBoundingBox(ResultIteratorGetPageIteratorConst(it),RIL_TEXTLINE,
                                                      &left,&top,&right,&bottom))continue;
                        char *raw=ResultIteratorGetUTF8Text(it,RIL_TEXTLINE);
                        if(!raw)continue;
                        NSString *s=[[NSString stringWithUTF8String:raw]
                            stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
                        DeleteText(raw);
                        if(s.length&&[s rangeOfString:@"[א-ת]{2,}" options:NSRegularExpressionSearch].location!=NSNotFound){
                            // Vision coordinates have the origin at lower left.
                            CGRect box=CGRectMake((double)left/w,1.0-(double)bottom/h,
                                                  (double)(right-left)/w,(double)(bottom-top)/h);
                            [lines addObject:@{@"box":[NSValue valueWithRect:box],@"text":s}];
                        }
                    }while(ResultIteratorNext(it,RIL_TEXTLINE));
                    ResultIteratorDelete(it);
                }
            }
            MonitorDelete(monitor);
        }
    }
    if(api)BaseAPIDelete(api);
    CGContextRelease(canvas);
    return lines;
}
#else
static NSArray<NSDictionary *> *hebrewText(CGImageRef image,const uint8_t *model,size_t modelSize) {return @[];}
#endif
