# Sample models

These models ship with Layerloft so the library has something to show before any folder is watched.

All files in this folder were designed by the project owner, Rrrrobert, and are licensed under
[Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
Every model added to this folder must use the same license and be the owner's own work.

They are all the same traffic cone, in different formats, so each format can be tested with the same model.

| File                             | What it is                                                                                                                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `traffic-cone.stl`               | Binary STL, Created with OpenSCAD                                                                                                                                                                                                                 |
| `traffic-cone.obj`               | Converted from the STL with OrcaSlicer, to test OBJ                                                                                                                                                                                               |
| `traffic-cone.3mf`               | 3MF, Created with OpenSCAD                                                                                                                                                                                                                        |
| `traffic-cone-parts.zip`         | The cone as three separate OpenSCAD 3MF parts (base, cone, stripes) in a zip                                                                                                                                                                      |
| `traffic-cone-orca.3mf`          | Saved by OrcaSlicer with three colored parts and project info, to test slicer 3MF files                                                                                                                                                           |
| `traffic-cone-vertex-colors.obj` | Made from `traffic-cone-orca.3mf`: an OBJ with the colors written in its vertices (`v x y z r g b`), to test OBJ colors                                                                                                                           |
| `traffic-cone-materials.obj`     | Made from `traffic-cone-orca.3mf`: an OBJ whose colors are in the materials of `traffic-cone-materials.mtl`, to test `.mtl` colors                                                                                                                |
| `traffic-cone-materials.mtl`     | The materials (one color each) for `traffic-cone-materials.obj`. Keep the two files together                                                                                                                                                      |
| `traffic-cone-all-in-one.zip`    | One zip with every case to test: the cone as STL, OBJ, 3MF and OrcaSlicer 3MF, and OBJs colored by vertices, by a `.mtl` next to them, by one `.mtl` shared at the top of the zip, and with a `.mtl` that is missing. Its `README.txt` lists them |
