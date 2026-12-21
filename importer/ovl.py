import json, numpy as np, cv2, sys
p=sys.argv[1]; m=json.load(open(p+'.json')); w,h=m['w'],m['h']; b=m['box']
a=np.frombuffer(open(p+'.rgb','rb').read(),np.uint8).reshape(h,w,3)[:,:,::-1]
a=a[b['y0']:b['y1']+1,b['x0']:b['x1']+1]
s=float(sys.argv[3]) if len(sys.argv)>3 else 1
cv2.imwrite(sys.argv[2], cv2.resize(a,None,fx=s,fy=s,interpolation=cv2.INTER_NEAREST))
