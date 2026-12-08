import Vision
import CoreImage
import AppKit
let a = CommandLine.arguments
let url = URL(fileURLWithPath: a[1])
let h = VNImageRequestHandler(url: url)
let r = VNGenerateForegroundInstanceMaskRequest()
try h.perform([r])
guard let o = r.results?.first else { print("no subject"); exit(1) }
let m = try o.generateScaledMaskForImage(forInstances: o.allInstances, from: h)
let mask = CIImage(cvPixelBuffer: m)
let src = CIImage(contentsOf: url)!
let white = CIImage(color: .white).cropped(to: src.extent)
let f = CIFilter(name: "CIBlendWithMask")!
f.setValue(src, forKey: kCIInputImageKey); f.setValue(white, forKey: kCIInputBackgroundImageKey); f.setValue(mask, forKey: kCIInputMaskImageKey)
let ctx = CIContext()
let out = f.outputImage!
try ctx.writePNGRepresentation(of: out, to: URL(fileURLWithPath: a[2]), format: CIFormat.RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
print("ok")
