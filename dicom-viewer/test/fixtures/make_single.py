"""A series holding exactly one image.

One slice is a picture, not a volume: there is nothing to reslice through and
no spacing between slices to measure along. The viewer has to say that and
carry on — and the bug this fixture exists to catch was that it did not.
Opening this series while a cross-plane measurement sat on a comparison pane
dereferenced the volume that had not been built, threw *inside* the load
before the busy flag was cleared, and left the viewer wedged behind a
"Reconstructing volume..." spinner that never went away. A viewer you have to
reload is worse than one that refuses.

So the assertions it supports are: the spinner clears, the status says why
there is no volume, MPR and 3D are disabled with the reason on them, and the
layout still responds.

Pixel Spacing *is* stated here, deliberately — the in-plane millimetre is
real on a single image, and only the through-plane one is missing. Confusing
the two is what make_nospacing.py is for.
"""
import numpy as np, os, shutil
from pydicom.dataset import Dataset, FileDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'series-single')
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(OUT)

ROWS = COLS = 96
study, series = generate_uid(), generate_uid()

hu = np.full((ROWS, COLS), -1000.0)
hu[20:76, 20:76] = 60.0
stored = np.clip(hu + 1024.0, 0, 4095).astype(np.uint16)

fm = Dataset()
fm.MediaStorageSOPClassUID = '1.2.840.10008.5.1.4.1.1.2'
fm.MediaStorageSOPInstanceUID = generate_uid()
fm.TransferSyntaxUID = ExplicitVRLittleEndian
ds = FileDataset(None, {}, file_meta=fm, preamble=b'\0' * 128)
ds.SOPClassUID = fm.MediaStorageSOPClassUID
ds.SOPInstanceUID = fm.MediaStorageSOPInstanceUID
ds.Modality = 'CT'
ds.PatientName = 'SINGLE^IMAGE'
ds.PatientID = 'SGL001'
ds.StudyDate = '20260301'
ds.StudyInstanceUID = study
ds.SeriesInstanceUID = series
ds.FrameOfReferenceUID = study
ds.StudyDescription = 'CT SINGLE IMAGE'
ds.SeriesDescription = 'Single image'
ds.SeriesNumber = 1
ds.InstanceNumber = 1
ds.Rows, ds.Columns = ROWS, COLS
ds.PixelSpacing = [1.0, 1.0]        # in-plane millimetre is real on one image
ds.SliceThickness = 1.0
ds.ImagePositionPatient = [0.0, 0.0, 0.0]
ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
ds.RescaleSlope = 1.0
ds.RescaleIntercept = -1024.0
ds.RescaleType = 'HU'
ds.WindowWidth = 400
ds.WindowCenter = 40
ds.SamplesPerPixel = 1
ds.PhotometricInterpretation = 'MONOCHROME2'
ds.BitsAllocated = 16
ds.BitsStored = 12
ds.HighBit = 11
ds.PixelRepresentation = 0
ds.PixelData = stored.tobytes()
ds.save_as(os.path.join(OUT, '000.dcm'), enforce_file_format=True)

print('wrote 1 slice - too few to reconstruct -> %s' % OUT)
