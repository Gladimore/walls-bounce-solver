import cv2, sys, struct, numpy as np
im=cv2.imread(sys.argv[1], cv2.IMREAD_COLOR)
if len(sys.argv)>3: # optional max dimension
    m=int(sys.argv[3]); s=min(1, m/max(im.shape[:2])); im=cv2.resize(im,None,fx=s,fy=s,interpolation=cv2.INTER_AREA) if s<1 else im
rgba=cv2.cvtColor(im,cv2.COLOR_BGR2RGBA)
open(sys.argv[2],'wb').write(struct.pack('<II',rgba.shape[1],rgba.shape[0])+rgba.tobytes())
