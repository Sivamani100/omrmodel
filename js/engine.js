/*
 * OMR engine (no dependencies). analyze(rgba, width, height, questionCount) -> { sel, pos, corners, flipped, warn }
 *
 * Pipeline: 1) find the sheet's magenta border (largest thin connected structure) -> 4 corners
 *           2) check orientation using the black QR code (top-right), rotate 180 deg if needed
 *           3) homography maps the reference layout (constants below) onto the photo
 *           4) average brightness of every bubble (21 sample points) vs the paper level of its 5-row group
 * Layout constants are measured on a reference scan of the NRI 160-question sheet (see tools/detect_bubbles.py).
 */
const OMR=(()=>{
// Layout of the NRI 160-question sheet, in px of the reference scan, relative to the frame's top-left corner
const FR={w:769,h:1114}, X0=37, Y0=33;
const XA=[80.7,205.3,329.4,453.5,577.5,702.5].map(v=>v-X0), DX=18.2;
const YS=[431.6,454.5,477.0,499.5,522.3,553.1,575.6,598.1,620.7,643.1,674.0,696.9,719.4,741.7,764.7,794.5,817.9,840.7,863.2,885.8,916.7,939.1,961.6,984.4,1007.2,1037.6,1060.5,1082.8,1105.5,1128.7].map(v=>v-Y0);
const L='ABCD';
function frame(d,w,h){ // largest connected magenta structure = sheet border; returns TL,TR,BR,BL
  const m=new Uint8Array(w*h);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){let r=0,g=0,b=0; // 3x3 mean to suppress sensor noise
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const p=((y+dy)*w+x+dx)*4;r+=d[p];g+=d[p+1];b+=d[p+2];}
    r/=9;g/=9;b/=9;const gy=.299*r+.587*g+.114*b;
    if(r-g>=7&&b-g>=2&&gy>35&&gy<236)m[y*w+x]=1;}
  const e=new Uint8Array(w*h); // 3x3 dilation to bridge antialiasing gaps
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const i=y*w+x;if(m[i]||m[i-1]||m[i+1]||m[i-w]||m[i+w]||m[i-w-1]||m[i-w+1]||m[i+w-1]||m[i+w+1])e[i]=1;}
  const seen=new Uint8Array(w*h),q=new Int32Array(w*h);let best=null,ba=0;
  for(let s=0;s<w*h;s++){if(!e[s]||seen[s])continue;
    let a=0,c=[null,null,null,null],v=[1e9,-1e9,-1e9,1e9],x0=w,x1=0,y0=h,y1=0,qh=0,qt=0;q[qt++]=s;seen[s]=1;
    while(qh<qt){const i=q[qh++],x=i%w,y=(i/w)|0;a++;
      if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
      const k=[x+y,x-y,x+y,x-y]; // TL min, TR max, BR max, BL min
      if(k[0]<v[0]){v[0]=k[0];c[0]=[x,y];} if(k[1]>v[1]){v[1]=k[1];c[1]=[x,y];}
      if(k[2]>v[2]){v[2]=k[2];c[2]=[x,y];} if(k[3]<v[3]){v[3]=k[3];c[3]=[x,y];}
      for(const j of [i-1,i+1,i-w,i+w]){if(j>=0&&j<w*h&&e[j]&&!seen[j]){seen[j]=1;q[qt++]=j;}}}
    const ar=(x1-x0)*(y1-y0);if(ar>ba&&a<0.3*ar){ba=ar;best={c,ar};}}
  if(!best||best.ar<0.15*w*h)return null;return best.c;
}
function homog(src,dst){ // solve H mapping src->dst (4 points)
  const A=[];for(let i=0;i<4;i++){const[x,y]=src[i],[u,v]=dst[i];
    A.push([x,y,1,0,0,0,-u*x,-u*y,u]);A.push([0,0,0,x,y,1,-v*x,-v*y,v]);}
  for(let c=0;c<8;c++){let p=c;for(let r=c+1;r<8;r++)if(Math.abs(A[r][c])>Math.abs(A[p][c]))p=r;[A[c],A[p]]=[A[p],A[c]];
    for(let r=0;r<8;r++){if(r===c)continue;const f=A[r][c]/A[c][c];for(let k=c;k<9;k++)A[r][k]-=f*A[c][k];}}
  return A.map((r,i)=>r[8]/r[i]);
}
const map=(H,x,y)=>{const z=H[6]*x+H[7]*y+1;return[(H[0]*x+H[1]*y+H[2])/z,(H[3]*x+H[4]*y+H[5])/z];};
function analyze(d,w,h,nq){
  let c=frame(d,w,h);if(!c)return{error:'Sheet border not found. Keep the whole sheet in view on a plain, contrasting background.'};
  const gray=new Float32Array(w*h);for(let i=0,p=0;i<w*h;i++,p+=4)gray[i]=.299*d[p]+.587*d[p+1]+.114*d[p+2];
  const px=(x,y)=>{x=Math.min(w-2,Math.max(0,x));y=Math.min(h-2,Math.max(0,y));const x0=x|0,y0=y|0,fx=x-x0,fy=y-y0,i=y0*w+x0;
    return gray[i]*(1-fx)*(1-fy)+gray[i+1]*fx*(1-fy)+gray[i+w]*(1-fx)*fy+gray[i+w+1]*fx*fy;};
  const W=FR.w,H=FR.h,can=[[0,0],[W,0],[W,H],[0,H]];
  const wd=Math.hypot(c[1][0]-c[0][0],c[1][1]-c[0][1]),ht=Math.hypot(c[3][0]-c[0][0],c[3][1]-c[0][1]);
  if(wd>ht)return{error:'Rotate the phone/sheet to portrait and retake.'};
  const dark=(Hm,x0,y0,x1,y1)=>{let s=0;for(let a=0;a<12;a++)for(let b=0;b<12;b++){const[u,v]=map(Hm,x0+(x1-x0)*a/11,y0+(y1-y0)*b/11);if(px(u,v)<60)s++;}return s/144;}; // share of near-black pixels (QR code)
  let Hm=homog(can,c);const dT=dark(Hm,W*.86,H*.02,W*.97,H*.09),dB=dark(Hm,W*.03,H*.91,W*.14,H*.98);
  const flip=dB>dT; // QR code sits top-right
  if(flip){c=[c[2],c[3],c[0],c[1]];Hm=homog(can,c);}
  const R=[0,2.4,4.4],pts=[[0,0]];for(const r of R.slice(1)){const n=r<3?8:12;for(let k=0;k<n;k++)pts.push([r*Math.cos(2*Math.PI*k/n),r*Math.sin(2*Math.PI*k/n)]);}
  const s=Math.sqrt(wd*ht)/Math.sqrt(W*H)||1,val=[],pos=[];
  for(let q=0;q<nq;q++){const b=(q/30)|0,r=q%30,vr=[],pr=[];
    for(let k=0;k<4;k++){const cx=XA[b]+DX*k,cy=YS[r];let t=0;
      for(const[dx,dy]of pts){const[u,v]=map(Hm,cx+dx,cy+dy);t+=px(u,v);}
      vr.push(t/pts.length);pr.push(map(Hm,cx,cy));}
    val.push(vr);pos.push(pr);}
  const sel=[],cnt=[];let nm=0;
  for(let q=0;q<nq;q++){ // paper level = median of the 5-row group containing q
    const g0=Math.floor((q%30)/5)*5+((q/30)|0)*30,all=[];
    for(let r=g0;r<Math.min(g0+5,nq);r++)all.push(...val[r]);all.sort((a,b)=>a-b);
    const paper=all[all.length>>1],m=[];
    val[q].forEach((v,k)=>{if(v<.72*paper&&paper-v>35)m.push(L[k]);});
    sel.push(m.join(''));nm+=m.length;}
  const warn=nm>nq*1.4?'Many marks detected: lighting/alignment may be off. Retake if the result looks wrong.':'';
  return{sel,pos,corners:c,flipped:flip,warn,val};
}
return{analyze,frame,FR};
})();
if(typeof module!=='undefined')module.exports=OMR;
