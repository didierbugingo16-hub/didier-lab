
const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const multer = require("multer");
const { createClient } = require("@supabase/supabase-js");
require("dotenv").config();

const app = express();

app.use(cors());
app.use(express.json());

const ADMIN_EMAIL = "remybugingo@gmail.com";
const BUCKET = "didier-files";
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_EXTENSIONS = [
    ".pdf",
    ".docx",
    ".html",
    ".txt"
];

const serviceAccount = require("./firebase-service-account.json");

admin.initializeApp({
    credential: admin.cert(serviceAccount)
});

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY
);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE
    }
});

// Verify Firebase login
async function verifyFirebaseUser(req, res, next) {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                error: "Missing Firebase token"
            });
        }

        const token = authHeader.substring(7);

        req.user = await admin.auth().verifyIdToken(token);

        next();

    } catch (error) {
        console.error("FIREBASE TOKEN ERROR:", error.message);

        return res.status(401).json({
            error: "Firebase authentication failed"
        });
    }
}

// Verify administrator
function verifyAdmin(req, res, next) {
    const email = (req.user.email || "").toLowerCase();

    if (email !== ADMIN_EMAIL.toLowerCase()) {
        return res.status(403).json({
            error: "Admin access only."
        });
    }

    next();
}

// Check allowed file type
function verifyFileType(req, res, next) {
    if (!req.file) {
        return res.status(400).json({
            error: "No file selected."
        });
    }

    const originalName = req.file.originalname;
    const extension = originalName
        .substring(originalName.lastIndexOf("."))
        .toLowerCase();

    if (!ALLOWED_EXTENSIONS.includes(extension)) {
        return res.status(400).json({
            error: "Only PDF, DOCX, HTML and TXT files are allowed."
        });
    }

    next();
}

// Backend status
app.get("/", (req, res) => {
    res.json({
        message: "Didier Lab backend is running!"
    });
});

// Existing personal upload
app.post(
    "/upload",
    verifyFirebaseUser,
    upload.single("file"),
    async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    error: "No file selected."
                });
            }

            const safeName = req.file.originalname.replace(
                /[^a-zA-Z0-9._-]/g,
                "_"
            );

            const filePath =
                `${req.user.uid}/${Date.now()}-${safeName}`;

            const { data, error } = await supabase.storage
                .from(BUCKET)
                .upload(filePath, req.file.buffer, {
                    contentType: req.file.mimetype,
                    upsert: false
                });

            if (error) {
                return res.status(500).json({
                    error: "Supabase upload failed.",
                    details: error.message
                });
            }

            return res.json({
                message: "Personal file uploaded successfully!",
                path: data.path
            });

        } catch (error) {
            console.error("PERSONAL UPLOAD ERROR:", error);

            return res.status(500).json({
                error: "Upload failed.",
                details: error.message
            });
        }
    }
);

// Admin uploads documents to shared library
app.post(
    "/library/upload",
    verifyFirebaseUser,
    verifyAdmin,
    upload.single("file"),
    verifyFileType,
    async (req, res) => {
        try {
            const safeName = req.file.originalname.replace(
                /[^a-zA-Z0-9._-]/g,
                "_"
            );

            const filePath =
                `library/${Date.now()}-${safeName}`;

            const { data, error } = await supabase.storage
                .from(BUCKET)
                .upload(filePath, req.file.buffer, {
                    contentType: req.file.mimetype,
                    upsert: false
                });

            if (error) {
                return res.status(500).json({
                    error: "Library upload failed.",
                    details: error.message
                });
            }

            return res.json({
                message: "Document added to Didier Lab Library!",
                path: data.path,
                name: safeName
            });

        } catch (error) {
            console.error("LIBRARY UPLOAD ERROR:", error);

            return res.status(500).json({
                error: "Library upload failed.",
                details: error.message
            });
        }
    }
);

// List shared library documents for logged-in users
app.get(
    "/library",
    verifyFirebaseUser,
    async (req, res) => {
        try {
            const { data, error } = await supabase.storage
                .from(BUCKET)
                .list("library", {
                    limit: 100,
                    sortBy: {
                        column: "created_at",
                        order: "desc"
                    }
                });

            if (error) {
                return res.status(500).json({
                    error: "Could not load library.",
                    details: error.message
                });
            }

            const documents = [];

            for (const file of data || []) {
                if (!file.name) continue;

                const path = `library/${file.name}`;

                const { data: signedData, error: signedError } =
                    await supabase.storage
                        .from(BUCKET)
                        .createSignedUrl(path, 3600);

                if (signedError) {
                    console.error("SIGNED URL ERROR:", signedError.message);
                    continue;
                }

                documents.push({
                    name: file.name,
                    path: path,
                    createdAt: file.created_at,
                    size: file.metadata?.size || 0,
                    url: signedData.signedUrl
                });
            }

            return res.json({
                message: "Library loaded successfully.",
                documents: documents
            });

        } catch (error) {
            console.error("LIBRARY LIST ERROR:", error);

            return res.status(500).json({
                error: "Could not load library.",
                details: error.message
            });
        }
    }
);

// Admin deletes shared library document
app.delete(
    "/library/delete",
    verifyFirebaseUser,
    verifyAdmin,
    async (req, res) => {
        try {
            const path = req.body.path;

            if (
                typeof path !== "string" ||
                !path.startsWith("library/") ||
                path.includes("..")
            ) {
                return res.status(400).json({
                    error: "Invalid library document path."
                });
            }

            const { error } = await supabase.storage
                .from(BUCKET)
                .remove([path]);

            if (error) {
                return res.status(500).json({
                    error: "Document deletion failed.",
                    details: error.message
                });
            }

            return res.json({
                message: "Library document deleted successfully."
            });

        } catch (error) {
            console.error("LIBRARY DELETE ERROR:", error);

            return res.status(500).json({
                error: "Document deletion failed.",
                details: error.message
            });
        }
    }
);

// Unknown routes return JSON
app.use((req, res) => {
    res.status(404).json({
        error: "Route not found.",
        requested: req.originalUrl
    });
});

// Error handler
app.use((error, req, res, next) => {
    console.error("BACKEND ERROR:", error.message);

    res.status(error.status || 500).json({
        error: "Backend error.",
        details: error.message
    });
});

app.listen(3000, () => {
    console.log("Didier Lab backend running on port 3000");
});
