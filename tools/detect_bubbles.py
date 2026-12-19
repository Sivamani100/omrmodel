from PIL import Image
import numpy as np
im = np.array(Image.open('../tests/sample/sample-sheet.png').convert('RGB')).astype(int)
r,g,b = im[...,0],im[...,1],im[...,2]
dark = ((r<140)&(g<120)&(b>90)&(b-g>40))
ys=[431.6,454.5,477.0,499.5,522.3,553.1,575.6,598.1,620.7,643.1,674.0,696.9,719.4,741.7,764.7,794.5,817.9,840.7,863.2,885.8,916.7,939.1,961.6,984.4,1007.2,1037.6,1060.5,1082.8,1105.5,1128.7]
xa=[80.7,205.3,329.4,453.5,577.5,702.5]
dx=18.2
res={}
for blk in range(6):
    for row in range(30):
        q=blk*30+row+1
        if q>160: continue
        fr=[]
        for k in range(4):
            cx=xa[blk]+dx*k; cy=ys[row]
            y0,y1,x0,x1=int(cy-6),int(cy+7),int(cx-6),int(cx+7)
            patch=dark[y0:y1,x0:x1]
            fr.append(patch.mean())
        res[q]=fr
import json
json.dump(res,open('fill.json','w'))
marked={}
for q,fr in res.items():
    m=[ 'ABCD'[i] for i,f in enumerate(fr) if f>0.35]
    marked[q]=m
bad={q:(m,[round(x,2) for x in res[q]]) for q,m in marked.items() if len(m)!=1}
print('non-single:',bad)
# print fill distribution
allf=sorted(f for fr in res.values() for f in fr)
import numpy as np
print(np.percentile(allf,[50,70,75,80,90,99]))
print([round(f,2) for f in allf if 0.1<f<0.5])
json.dump(marked,open('marked.json','w'))
print(''.join(m[0] if len(m)==1 else '?' for q,m in sorted(marked.items())))
