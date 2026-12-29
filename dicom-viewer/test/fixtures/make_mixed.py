"""A series with one slice whose image matrix differs from the rest.

V.build() excludes such a slice, so the volume is one slice shorter than the
series and every volume index after the gap points at a different file than
the same index in the series. That is not a hypothetical: the DICOM tag panel
indexed the series while the slice slider counted the volume, and so named
the neighbouring image — its Instance Number, its SOP Instance UID, its Image
Position and its file name — for every slice past the excluded one.

Each slice's disc carries a Hounsfield value that encodes its own file
number, so a test can read the pixels on screen and say which file it is
looking at, rather than trusting the index.
"""
import numpy as np, os, shutil
from pydicom.dataset import Dataset, FileDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'series-mixed')
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(OUT)

DEPTH = 12
ODD = 5                      # the one slice with a different matrix
study, series = generate_uid(), generate_uid()

for k in range(DEPTH):
    rows = cols = 64 if k == ODD else 128
    hu = np.full((rows, cols), -1000.0)
    # 100 + k HU: readable off the screen, and unique per source file.
    yy, xx = np.mgrid[0:rows, 0:cols]
    r = np.sqrt((yy - rows / 2.0) ** 2 + (xx - cols / 2.0) ** 2)
    hu[r < rows * 0.3] = 100.0 + k
    stored = np.clip(hu + 1024.0, 0, 4095).astype(np.uint16)

    fm = Dataset()
    fm.MediaStorageSOPClassUID = '1.2.840.10008.5.1.4.1.1.2'
    fm.MediaStorageSOPInstanceUID = generate_uid()
    fm.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=fm, preamble=b'\0' * 128)
    ds.SOPClassUID = fm.MediaStorageSOPClassUID
    ds.SOPInstanceUID = fm.MediaStorageSOPInstanceUID
    ds.Modality = 'CT'
    ds.PatientName = 'MIXED^MATRIX'
    ds.PatientID = 'MIX001'
    ds.StudyDate = '20260401'
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.FrameOfReferenceUID = study
    ds.StudyDescription = 'CT MIXED MATRIX'
    ds.SeriesDescription = 'One odd slice'
    ds.SeriesNumber = 1
    ds.InstanceNumber = k + 1
    ds.Rows, ds.Columns = rows, cols
    ds.PixelSpacing = [1.0, 1.0]
    ds.SliceThickness = 1.0
    ds.ImagePositionPatient = [0.0, 0.0, float(k)]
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
    ds.save_as(os.path.join(OUT, 's%03d.dcm' % k), enforce_file_format=True)

print('wrote %d slices, %d x %d, except s%03d which is 64 x 64' %
      (DEPTH, 128, 128, ODD))
print('slice k carries a disc of (100 + k) HU, so the pixels name the file')
