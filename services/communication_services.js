const { default: axios } = require("axios")


const sendWhatsappMessage = async ({ senderPhoneNumberId, to, type, content }) => {

    try {
        const result = await axios.post(process.env.CN_WABA_URL,
            {
                phone_number_id: senderPhoneNumberId,
                to,
                type,
                content
            },
            {
                headers: {
                    'x-service-api-key': process.env.CN_SECRET_API_KEY,
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                }
            }
        )

        return result

    } catch (error) {
        // throw error
    }
}

const sendWhatsappBroadcastMessage = async ({ senderPhoneNumberId, broadcastNumbers = [], type, content }) => {

    try {

        const results = await Promise.allSettled(
            broadcastNumbers.map((to) =>
                axios.post(
                    process.env.CN_WABA_URL,
                    {
                        phone_number_id: senderPhoneNumberId,
                        to,
                        type,
                        content,
                    },
                    {
                        headers: {
                            "x-service-api-key": process.env.CN_SECRET_API_KEY,
                            "Content-Type": "application/json",
                            Accept: "application/json",
                        },
                    }
                )
            )
        );

        return result

    } catch (error) {
        // throw error
    }
}

module.exports = { sendWhatsappMessage, sendWhatsappBroadcastMessage }