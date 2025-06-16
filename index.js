require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { MongoClient, ServerApiVersion } = require("mongodb");
const app = express();
const port = process.env.PORT || 3000;

const { ObjectId } = require("mongodb");

//Middlewares
app.use(cors());
app.use(express.json());

const admin = require("firebase-admin");
const decoded = Buffer.from(process.env.FB_SERVICE_KEY, "base64").toString("utf-8");
const serviceAccount = JSON.parse(decoded);

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster-lib.kdiygrk.mongodb.net/?retryWrites=true&w=majority&appName=Cluster-Lib`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});



admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});


const verifyFirebaseToken = async (req, res, next) => {
  console.log("Verifying Firebase token...", req.headers);
  const authHeader = req.headers?.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).send({ message: "Unauthorized" });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded= await admin.auth().verifyIdToken(token);
    req.decoded = decoded;
    next();
  } catch (err) {
    res.status(401).send({ message: "Unauthorized" });
  }
}
const verifyTokenEmail = async (req, res, next) => {
  if(req.query.email !== req.decoded.email) {
        return res.status(403).send({ message: "Forbidden" });
      }
  next();
}

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    // await client.connect();
    const booksCollection = client.db("booksDB").collection("books");
    const borrowedCollection = client.db("booksDB").collection("borrowedBooks");

    app.get("/borrowed", verifyFirebaseToken,verifyTokenEmail, async (req, res) => {
      const email = req.query.email;
      if (!email)
        return res.status(400).json({ message: "Email query param required" });
      try {
        const borrowedBooks = await borrowedCollection
          .aggregate([
            { $match: { email } },
            {
              $lookup: {
                from: "books",
                localField: "bookId",
                foreignField: "_id",
                as: "book",
              },
            },
            { $unwind: "$book" },
            { $sort: { borrowedAt: -1 } },
          ])
          .toArray();

        res.json(borrowedBooks);
      } catch (err) {
        console.error(err);
        res
          .status(500)
          .json({ message: "Server error fetching borrowed books" });
      }
    });
    app.post("/return/:borrowId",verifyFirebaseToken, verifyTokenEmail, async (req, res) => {
      const borrowId = req.params.borrowId;
      const { bookId } = req.body;

      if (!borrowId || !bookId) {
        return res
          .status(400)
          .json({ message: "borrowId and bookId required" });
      }

      try {
        const deleteResult = await borrowedCollection.deleteOne({
          _id: new ObjectId(borrowId),
        });
        if (deleteResult.deletedCount === 0) {
          return res.status(400).json({ message: "Borrow record not found" });
        }
        const updateResult = await booksCollection.updateOne(
          { _id: new ObjectId(bookId) },
          { $inc: { quantity: 1 } }
        );
        if (updateResult.modifiedCount === 0) {
          return res
            .status(400)
            .json({ message: "Failed to update book quantity" });
        }
        res.json({ success: true, message: "Book returned successfully" });
      } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Server error during return" });
      }
    });


    app.get("/borrowed/check", async (req, res) => {
      const { email, bookId } = req.query;

      if (!email || !bookId) {
        return res
          .status(400)
          .json({ isBorrowed: false, message: "Missing email or bookId" });
      }
      try {
        const alreadyBorrowed = await borrowedCollection.findOne({
          email,
          bookId: new ObjectId(bookId),
        });
        res.json({ isBorrowed: !!alreadyBorrowed });
      } catch (err) {
        console.error("Borrowed check error:", err);
        res.status(500).json({ isBorrowed: false, message: "Server error" });
      }
    });

    app.post("/borrow/:id", verifyFirebaseToken, async (req, res) => {
      const bookId = req.params.id;
      const { name, email, returnDate } = req.body;
      // console.log('Received borrow request.');
      // console.log('Params:', req.params);
      // console.log('Body:', req.body);
      try {
         const currentBorrowedCount = await borrowedCollection.countDocuments({ email });

        if (currentBorrowedCount >= 3) {
        return res.status(400).json({
        success: false,
        message: "You have already borrowed 3 books. Return one to borrow more.",
      });
    }
        const updateResult = await booksCollection.updateOne(
          { _id: new ObjectId(bookId), quantity: { $gt: 0 } },
          { $inc: { quantity: -1 } }
        );
        if (updateResult.modifiedCount === 0) {
          return res
            .status(400)
            .json({ message: "Book not available to borrow." });
        }
        const updatedBook = await booksCollection.findOne({
          _id: new ObjectId(bookId),
        });
        const borrowedData = {
          bookId: new ObjectId(bookId),
          name,
          email,
          returnDate,
          borrowedAt: new Date(),
        };
        await borrowedCollection.insertOne(borrowedData);
        res.status(200).json({
          success: true,
          message: "Book borrowed successfully.",
          updatedBook,
        });
      } catch (err) {
        console.error("Error:", err);
        res.status(500).json({ message: "Server error while borrowing book." });
      }
    });


    app.get("/books", async (req, res) => {
      const { category } = req.query;
      try {
        let filter = {};
        if (category) {
          filter.category = category;
        }
        const books = await booksCollection.find(filter).toArray();
        res.send(books);
      } catch (err) {
        console.error("Error fetching books:", err);
        res.status(500).send({ error: "Failed to fetch books" });
      }
    });


    app.get("/books/:id", async (req, res) => {
      const { id } = req.params;
      // console.log("Fetching Book ID:", id);
      if (!ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid ID format" });
      }
      try {
        const book = await booksCollection.findOne({ _id: new ObjectId(id) });
        if (!book) {
          return res.status(404).json({ message: "Book not found" });
        }
        res.status(200).json(book);
      } catch (err) {
        console.error("Error while fetching book:", err);
        res.status(500).json({ message: "Server error", error: err.message });
      }
    });


    app.patch("/books/:id", async (req, res) => {
      const { id } = req.params;
      const updatedData = req.body;
      if ("_id" in updatedData) {
        delete updatedData._id;
      }
      try {
        const result = await booksCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updatedData }
        );
        res.send(result);
      } catch (err) {
        console.error("Error updating book:", err);
        res.status(500).send({ error: "Failed to update book" });
      }
    });

    app.get("/books", async (req, res) => {
      const result = await booksCollection.find().toArray();
      res.send(result);
    });

    app.post("/books", async (req, res) => {
      const newBook = req.body;
      //   console.log(newBook);
      const result = await booksCollection.insertOne(newBook);
      res.send(result);
    });
    // Send a ping to confirm a successful connection
    // await client.db("admin").command({ ping: 1 });
    console.log(
      "Pinged your deployment. You successfully connected to MongoDB!"
    );
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("Welcome to my Library Management Project: BooKitsu!");
});

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});
