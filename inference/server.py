from io import BytesIO
import json

import torch
from flask import Flask, jsonify, request
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError
from rembg import new_session, remove
from spandrel import ImageModelDescriptor, ModelLoader
from torchvision.models.detection import (
    SSDLite320_MobileNet_V3_Large_Weights,
    ssdlite320_mobilenet_v3_large,
)
from torchvision.transforms.functional import to_pil_image, to_tensor

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 25_000_000
torch.set_num_threads(2)
weights = SSDLite320_MobileNet_V3_Large_Weights.COCO_V1
model = ssdlite320_mobilenet_v3_large(weights=weights).eval()
preprocess = weights.transforms()
categories = weights.meta["categories"]
background_session = new_session("u2netp", providers=["CPUExecutionProvider"])
upscale_model = ModelLoader().load_from_file("/opt/models/RealESRGAN_x2plus.pth")
if not isinstance(upscale_model, ImageModelDescriptor) or upscale_model.scale != 2:
    raise RuntimeError("Expected a 2x Real-ESRGAN image model")
upscale_model.eval()
UPSCALE_MAX_PIXELS = 2_100_000
UPSCALE_TILE_SIZE = 192
UPSCALE_TILE_PADDING = 16


def ai_parameters():
    raw = request.headers.get("X-PixPro-Parameters")
    if not raw:
        return {}
    try:
        parameters = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return parameters if isinstance(parameters, dict) else {}


@app.get("/health")
def health():
    return {"status": "ready"}


@app.post("/detect")
def detect():
    try:
        with Image.open(BytesIO(request.get_data())) as image:
            if image.width * image.height > Image.MAX_IMAGE_PIXELS:
                return {"error": "Image exceeds the pixel limit"}, 413
            image.thumbnail((1024, 1024))
            tensor = preprocess(ImageOps.exif_transpose(image).convert("RGB"))
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        return {"error": "Invalid or oversized image"}, 400

    with torch.inference_mode():
        result = model([tensor])[0]

    parameters = ai_parameters()
    confidence = parameters.get("confidence", 0.35)
    if isinstance(confidence, bool) or not isinstance(confidence, (int, float)):
        return {"error": "Parameter confidence must be a number"}, 400
    confidence = float(confidence)
    if confidence < 0 or confidence > 1:
        return {"error": "Parameter confidence must be between 0 and 1"}, 400

    predictions = [
        {"label": categories[label], "confidence": score}
        for label, score in zip(result["labels"].tolist(), result["scores"].tolist())
        if score >= confidence
    ]
    return jsonify(predictions=predictions)


@app.post("/remove-background")
def remove_background():
    try:
        with Image.open(BytesIO(request.get_data())) as image:
            if image.width * image.height > Image.MAX_IMAGE_PIXELS:
                return {"error": "Image exceeds the pixel limit"}, 413
            original = ImageOps.exif_transpose(image).convert("RGBA")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        return {"error": "Invalid or oversized image"}, 400

    alpha_matting = ai_parameters().get("alphaMatting", False)
    if not isinstance(alpha_matting, bool):
        return {"error": "Parameter alphaMatting must be boolean"}, 400
    cutout = remove(
        original,
        session=background_session,
        alpha_matting=alpha_matting,
    )
    output = BytesIO()
    cutout.save(output, format="PNG")
    return app.response_class(output.getvalue(), mimetype="image/png")


@torch.inference_mode()
def upscale_tiles(original):
    width, height = original.size
    restored = Image.new("RGB", (width * 2, height * 2))
    rgb = original.convert("RGB")
    for y in range(0, height, UPSCALE_TILE_SIZE):
        for x in range(0, width, UPSCALE_TILE_SIZE):
            right = min(x + UPSCALE_TILE_SIZE, width)
            bottom = min(y + UPSCALE_TILE_SIZE, height)
            left_pad = max(0, x - UPSCALE_TILE_PADDING)
            top_pad = max(0, y - UPSCALE_TILE_PADDING)
            tile = rgb.crop((
                left_pad,
                top_pad,
                min(right + UPSCALE_TILE_PADDING, width),
                min(bottom + UPSCALE_TILE_PADDING, height),
            ))
            prediction = upscale_model(to_tensor(tile).unsqueeze(0))[0]
            tile_output = to_pil_image(prediction.clamp(0, 1))
            restored.paste(tile_output.crop((
                (x - left_pad) * 2, (y - top_pad) * 2,
                (right - left_pad) * 2, (bottom - top_pad) * 2,
            )), (x * 2, y * 2))
    output = restored.filter(ImageFilter.UnsharpMask(radius=1.4, percent=155, threshold=3))
    if "A" in original.getbands():
        output.putalpha(original.getchannel("A").resize(output.size, Image.Resampling.LANCZOS))
    return output


@app.post("/upscale")
def upscale():
    try:
        with Image.open(BytesIO(request.get_data())) as image:
            if image.width * image.height > UPSCALE_MAX_PIXELS:
                return {"error": "Upscale accepts up to 2.1 megapixels per image"}, 413
            original = ImageOps.exif_transpose(image)
            if "transparency" in original.info:
                original = original.convert("RGBA")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        return {"error": "Invalid or oversized image"}, 400

    scale = ai_parameters().get("scale", 2)
    if isinstance(scale, bool) or scale not in (2, 4):
        return {"error": "Parameter scale must be one of: 2, 4"}, 400

    output = BytesIO()
    restored = upscale_tiles(original)
    if scale == 4:
        restored = restored.resize(
            (original.width * 4, original.height * 4),
            Image.Resampling.LANCZOS,
        )
    restored.save(output, format="PNG")
    return app.response_class(output.getvalue(), mimetype="image/png")
