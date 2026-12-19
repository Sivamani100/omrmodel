"""Creates simulated phone photos (perspective tilt, shading, noise, blur, upside-down) in tests/photos.
Usage (from project root):  pip install pillow numpy && python3 tools/make_test_photos.py"""
from PIL import Image, ImageFilter
import numpy as np, os
src = Image.open('tests/sample/sample-sheet.png').convert('RGB'); os.makedirs('tests/photos', exist_ok=True)
def coeffs(pa, pb):
    A=[];B=[]
    for p1,p2 in zip(pa,pb):
        A.append([p1[0],p1[1],1,0,0,0,-p2[0]*p1[0],-p2[0]*p1[1]]);B.append(p2[0])
        A.append([0,0,0,p1[0],p1[1],1,-p2[1]*p1[0],-p2[1]*p1[1]]);B.append(p2[1])
    return np.linalg.solve(np.array(A,float),np.array(B,float)).tolist()
def make(name, quad, flip=False, shade=.2, blur=.9, noise=4, seed=1):
    np.random.seed(seed); im = src.rotate(180) if flip else src; W,H = 1200,1500
    o = im.transform((W,H), Image.PERSPECTIVE, coeffs(quad,[(0,0),(844,0),(844,1184),(0,1184)]), Image.BICUBIC, fillcolor=(60,55,50))
    a = np.array(o).astype(float); a *= (1-shade*np.linspace(0,1,W)[None,:,None]); a += np.random.normal(0,noise,a.shape)
    Image.fromarray(np.clip(a,0,255).astype('uint8')).filter(ImageFilter.GaussianBlur(blur)).save(f'tests/photos/{name}.jpg', quality=75)
make('photo1_tilt', [(130,90),(1050,150),(1090,1400),(90,1360)], shade=.2)
make('photo2_strong_tilt', [(200,60),(1100,200),(1000,1420),(60,1300)], shade=.3, seed=2)
make('photo3_upside_down', [(110,110),(1070,70),(1110,1380),(150,1420)], flip=True, shade=.25, seed=3)
print('written to tests/photos')
