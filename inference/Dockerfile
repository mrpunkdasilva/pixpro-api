FROM python:3.12-slim

ENV TORCH_HOME=/opt/torch U2NET_HOME=/opt/rembg OMP_NUM_THREADS=2 PYTHONUNBUFFERED=1
WORKDIR /app

RUN pip install --no-cache-dir torch==2.7.1 torchvision==0.22.1 --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir Flask==3.1.2 gunicorn==23.0.0 Pillow==11.3.0
RUN pip install --no-cache-dir 'rembg[cpu]==2.0.67'
RUN pip install --no-cache-dir spandrel==0.4.1
ADD --chmod=644 --checksum=sha256:49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth /opt/models/RealESRGAN_x2plus.pth

COPY server.py .
RUN python -c "import server" && chmod -R a+rX "$TORCH_HOME" "$U2NET_HOME"
# Numba precisa validar a escrita nos caches compilados pelo PyMatting.
RUN chmod 755 /opt/models && chmod 644 /opt/models/RealESRGAN_x2plus.pth \
    && find /usr/local/lib/python3.12/site-packages/pymatting -type d -name __pycache__ \
    -exec chown -R 10001:10001 {} +
USER 10001:10001
EXPOSE 8090
CMD ["gunicorn", "--bind", "0.0.0.0:8090", "--threads", "2", "--timeout", "210", "server:app"]
