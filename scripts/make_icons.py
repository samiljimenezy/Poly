"""Genera build/icon.ico, build/icon.png y src/renderer/assets/mark.png a partir del logo original.
Uso: python3 scripts/make_icons.py <ruta-logo.png>"""
import sys, os
from PIL import Image
src = sys.argv[1] if len(sys.argv) > 1 else 'build/logo-source.png'
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
img = Image.open(src).convert('RGBA')
W, H = img.size
# Recorte del símbolo cuadrado (sin el texto POLY). Coordenadas relativas al logo 1254x1254.
box = tuple(int(v * W / 1254) for v in (352, 208, 902, 778))
mark = img.crop(box)
# Fondo transparente fuera del cuadrado redondeado: máscara por distancia al color de fondo exterior.
bg = img.getpixel((10, 10))[:3]
px = mark.load()
for y in range(mark.size[1]):
    for x in range(mark.size[0]):
        r, g, b, a = px[x, y]
        if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) < 10:
            px[x, y] = (r, g, b, 0)
mark = mark.resize((512, 512), Image.LANCZOS)
os.makedirs(os.path.join(root, 'src/renderer/assets'), exist_ok=True)
mark.save(os.path.join(root, 'build/icon.png'))
mark.resize((128, 128), Image.LANCZOS).save(os.path.join(root, 'src/renderer/assets/mark.png'))
mark.save(os.path.join(root, 'build/icon.ico'), sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
img.save(os.path.join(root, 'build/logo-source.png'))
print('ok', box)
