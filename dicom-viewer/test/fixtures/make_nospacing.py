"""A CT series that states no Pixel Spacing at all.

Every number this viewer prints in millimetres rests on Pixel Spacing
(0028,0030). A series that does not state it cannot be measured in
millimetres, and the viewer's rule is to say "px" rather than guess — but the
rule has to hold *per pane*, not per viewer. The bug this fixture exists to
catch was exactly that: calibration was resolved from whichever series was
current, so a comparison pane showing this series reported "19.2 mm" for a
40-pixel line, taking the millimetre from the other study on screen.

So the assertions it supports are: the ROI, the report and the scale bar all
refuse the millimetre on this series, whichever pane it is in and whatever
else is loaded beside it.

Eight slices, because MPR needs a stack: the refusal has to survive a volume
being built, not just a single image.
"""
import numpy as np, os, shutil
from pydicom.dataset import Dataset, FileDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'series-nospacing')
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(OUT)

DEPTH = 8
ROWS = COLS = 96
study, series = generate_uid(), generate_uid()

for k in range(DEPTH):
    # A plain 60 HU block on air, so an ROI has something uniform to sit on.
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
    ds.PatientName = 'NOSPACE^PHANTOM'
    ds.PatientID = 'NSP001'
    ds.StudyDate = '20260301'
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.FrameOfReferenceUID = study
    ds.StudyDescription = 'CT NO PIXEL SPACING'
    ds.SeriesDescription = 'No pixel spacing'
    ds.SeriesNumber = 1
    ds.InstanceNumber = k + 1
    ds.Rows, ds.Columns = ROWS, COLS
    # No PixelSpacing (0028,0030), and no Imager Pixel Spacing either. This
    # omission is the whole fixture: do not "fix" it.
    ds.SliceThickness = 1.0
    # The geometry is otherwise sound, so nothing else can be blamed for the
    # refusal: positions, orientation and frame of reference are all stated.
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
    ds.save_as(os.path.join(OUT, '%03d.dcm' % k), enforce_file_format=True)

print('wrote %d slices with no Pixel Spacing -> %s' % (DEPTH, OUT))
