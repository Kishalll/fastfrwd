Memory in Python

Python keeps a count of how many names point to each object. When the count reaches zero the memory is given back straight away. A second pass looks for groups of objects that only point to each other.

The word del removes a name, not the object behind it. Large lists stay alive as long as anything still refers to them. For files and locks, use a with block so they are closed on time.
